-- ============================================================================
-- VERR GEAR — Fase 1: Fondasi & Keamanan
-- Schema: profiles, license_keys, messages, overlays
-- Triggers, RPC (redeem / admin), RLS ketat, RBAC admin, Realtime publication
-- ============================================================================

create extension if not exists pgcrypto with schema extensions;

-- ----------------------------------------------------------------------------
-- Utility trigger: maintain updated_at
-- ----------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ----------------------------------------------------------------------------
-- Tables
-- ----------------------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  username text not null,
  role text not null default 'user' check (role in ('user', 'admin')),
  tier text not null default 'free' check (tier in ('free', 'premium')),
  premium_until timestamptz,
  avatar_url text,
  banner_url text,
  bio text,
  theme_config jsonb not null default '{}'::jsonb,
  hwid text,
  created_at timestamptz not null default now(),
  constraint profiles_username_format check (username ~ '^[a-z0-9_]{3,24}$'),
  constraint profiles_bio_length check (bio is null or char_length(bio) <= 300),
  constraint profiles_url_length check (
    (avatar_url is null or char_length(avatar_url) <= 2048)
    and (banner_url is null or char_length(banner_url) <= 2048)
  )
);

create unique index if not exists profiles_username_lower_key
  on public.profiles (lower(username));

create table if not exists public.license_keys (
  id uuid primary key default gen_random_uuid(),
  key_code text not null unique,
  duration_days integer check (duration_days is null or duration_days > 0),
  is_used boolean not null default false,
  used_by uuid references public.profiles (id) on delete set null,
  hwid text,
  expires_at timestamptz,
  revoked_at timestamptz,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint license_keys_code_format check (key_code ~ '^VERR-[A-Z0-9]+(-[A-Z0-9]+)+$')
);

create index if not exists license_keys_used_by_idx on public.license_keys (used_by);
create index if not exists license_keys_created_at_idx on public.license_keys (created_at desc);
create index if not exists license_keys_unused_idx on public.license_keys (created_at desc) where is_used = false;

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  channel text not null check (channel in ('general', 'mabar-ff', 'mabar-non-ff', 'share-preset', 'lapor-bug')),
  user_id uuid not null references public.profiles (id) on delete cascade,
  content text not null check (char_length(content) between 1 and 1000),
  preset_payload jsonb,
  created_at timestamptz not null default now()
);

create index if not exists messages_channel_created_idx on public.messages (channel, created_at desc);
create index if not exists messages_user_idx on public.messages (user_id);

create table if not exists public.overlays (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  type text not null check (type in ('input', 'queue', 'donate', 'crosshair')),
  name text not null check (char_length(name) between 1 and 80),
  config_json jsonb not null default '{}'::jsonb,
  is_active boolean not null default false,
  updated_at timestamptz not null default now()
);

create index if not exists overlays_user_idx on public.overlays (user_id);
create index if not exists overlays_user_type_idx on public.overlays (user_id, type);

drop trigger if exists overlays_set_updated_at on public.overlays;
create trigger overlays_set_updated_at
  before update on public.overlays
  for each row execute function public.set_updated_at();

-- ----------------------------------------------------------------------------
-- Auto-create profile on auth.users insert
-- ----------------------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_base text;
  v_username text;
  v_suffix text;
  v_attempt integer := 0;
begin
  v_base := lower(coalesce(new.raw_user_meta_data ->> 'username', ''));
  v_base := regexp_replace(v_base, '[^a-z0-9_]+', '', 'g');

  if char_length(v_base) < 3 then
    v_base := 'user_' || substr(replace(new.id::text, '-', ''), 1, 8);
  end if;
  v_base := left(v_base, 20);
  v_username := v_base;

  loop
    exit when not exists (
      select 1 from public.profiles p where lower(p.username) = v_username
    );
    v_attempt := v_attempt + 1;
    v_suffix := substr(
      md5(random()::text || clock_timestamp()::text || new.id::text),
      1,
      4 + least(v_attempt, 4)
    );
    v_username := left(v_base, 24 - char_length(v_suffix) - 1) || '_' || v_suffix;
  end loop;

  insert into public.profiles (id, username)
  values (new.id, v_username)
  on conflict (id) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ----------------------------------------------------------------------------
-- RBAC helper: is the caller an admin?
-- SECURITY DEFINER avoids recursive RLS lookups on profiles.
-- ----------------------------------------------------------------------------
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles p
    where p.id = (select auth.uid())
      and p.role = 'admin'
  );
$$;

-- ----------------------------------------------------------------------------
-- Current profile with lazy premium expiry (downgrades to free, keeps data)
-- ----------------------------------------------------------------------------
create or replace function public.get_my_profile()
returns public.profiles
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_profile public.profiles;
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = '28000';
  end if;

  update public.profiles
     set tier = 'free'
   where id = v_uid
     and tier = 'premium'
     and premium_until is not null
     and premium_until <= now();

  select * into v_profile from public.profiles where id = v_uid;
  if not found then
    raise exception 'PROFILE_NOT_FOUND';
  end if;

  return v_profile;
end;
$$;

-- ----------------------------------------------------------------------------
-- Redeem license key (atomic, row-locked)
-- Errors: NOT_AUTHENTICATED, INVALID_KEY, KEY_REVOKED, KEY_ALREADY_USED,
--         KEY_EXPIRED, HWID_MISMATCH, PROFILE_NOT_FOUND
-- ----------------------------------------------------------------------------
create or replace function public.redeem_license_key(
  p_key_code text,
  p_hwid text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_code text;
  v_hwid text := nullif(trim(coalesce(p_hwid, '')), '');
  v_now timestamptz := now();
  v_key public.license_keys;
  v_profile public.profiles;
  v_base timestamptz;
  v_new_until timestamptz;
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = '28000';
  end if;
  if p_key_code is null or char_length(trim(p_key_code)) = 0 then
    raise exception 'INVALID_KEY';
  end if;

  v_code := upper(trim(p_key_code));

  select * into v_key
  from public.license_keys
  where key_code = v_code
  for update;

  if not found then
    raise exception 'INVALID_KEY';
  end if;
  if v_key.revoked_at is not null then
    raise exception 'KEY_REVOKED';
  end if;
  if v_key.is_used then
    raise exception 'KEY_ALREADY_USED';
  end if;
  if v_key.expires_at is not null and v_key.expires_at <= v_now then
    raise exception 'KEY_EXPIRED';
  end if;
  if v_key.hwid is not null and (v_hwid is null or v_key.hwid <> v_hwid) then
    raise exception 'HWID_MISMATCH';
  end if;

  select * into v_profile
  from public.profiles
  where id = v_uid
  for update;

  if not found then
    raise exception 'PROFILE_NOT_FOUND';
  end if;

  if v_key.duration_days is null then
    -- Lifetime key
    v_new_until := null;
  elsif v_profile.tier = 'premium' and v_profile.premium_until is null then
    -- Already lifetime: keep it lifetime
    v_new_until := null;
  else
    v_base := greatest(
      v_now,
      case
        when v_profile.tier = 'premium' and v_profile.premium_until is not null
          then v_profile.premium_until
        else v_now
      end
    );
    v_new_until := v_base + make_interval(days => v_key.duration_days);
  end if;

  update public.license_keys
     set is_used = true,
         used_by = v_uid,
         hwid = coalesce(v_key.hwid, v_hwid),
         expires_at = v_new_until
   where id = v_key.id;

  update public.profiles
     set tier = 'premium',
         premium_until = v_new_until,
         hwid = coalesce(v_hwid, hwid)
   where id = v_uid;

  return jsonb_build_object(
    'success', true,
    'tier', 'premium',
    'is_lifetime', (v_new_until is null),
    'premium_until', v_new_until,
    'duration_days', v_key.duration_days
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- Admin: batch generate license keys
-- p_duration_days: 7 | 30 | 90 | 365 | null (Lifetime)
-- ----------------------------------------------------------------------------
create or replace function public.admin_generate_license_keys(
  p_duration_days integer,
  p_count integer
)
returns setof public.license_keys
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_prefix text;
  v_count integer;
  v_rand text;
  v_code text;
  v_inserted integer := 0;
  v_attempts integer := 0;
  v_row public.license_keys;
begin
  if v_uid is null or not public.is_admin() then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;
  if p_duration_days is not null and p_duration_days not in (7, 30, 90, 365) then
    raise exception 'INVALID_DURATION';
  end if;

  v_count := coalesce(p_count, 1);
  if v_count < 1 or v_count > 100 then
    raise exception 'INVALID_COUNT';
  end if;

  v_prefix := case when p_duration_days is null then 'LIFE' else p_duration_days || 'D' end;

  while v_inserted < v_count and v_attempts < v_count * 20 loop
    v_attempts := v_attempts + 1;
    v_rand := upper(encode(extensions.gen_random_bytes(8), 'hex'));
    v_code := 'VERR-' || v_prefix || '-' ||
              substr(v_rand, 1, 4) || '-' ||
              substr(v_rand, 5, 4) || '-' ||
              substr(v_rand, 9, 4) || '-' ||
              substr(v_rand, 13, 4);

    begin
      insert into public.license_keys (key_code, duration_days, created_by)
      values (v_code, p_duration_days, v_uid)
      returning * into v_row;

      v_inserted := v_inserted + 1;
      return next v_row;
    exception when unique_violation then
      -- incredibly unlikely collision; retry with a new random code
      null;
    end;
  end loop;

  if v_inserted < v_count then
    raise exception 'GENERATION_FAILED';
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- Admin: revoke license key (also downgrades an active holder)
-- ----------------------------------------------------------------------------
create or replace function public.admin_revoke_license_key(p_key_id uuid)
returns public.license_keys
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_key public.license_keys;
begin
  if v_uid is null or not public.is_admin() then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;

  select * into v_key
  from public.license_keys
  where id = p_key_id
  for update;

  if not found then
    raise exception 'KEY_NOT_FOUND';
  end if;

  update public.license_keys
     set revoked_at = coalesce(revoked_at, now())
   where id = p_key_id
   returning * into v_key;

  if v_key.used_by is not null
     and (v_key.expires_at is null or v_key.expires_at > now()) then
    update public.profiles
       set tier = 'free',
           premium_until = null
     where id = v_key.used_by;
  end if;

  return v_key;
end;
$$;

-- ----------------------------------------------------------------------------
-- Function privileges (functions are EXECUTE-able by PUBLIC by default)
-- ----------------------------------------------------------------------------
revoke all on function public.handle_new_user() from public, anon, authenticated;
revoke all on function public.set_updated_at() from public, anon, authenticated;

revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated, service_role;

revoke all on function public.get_my_profile() from public, anon;
grant execute on function public.get_my_profile() to authenticated, service_role;

revoke all on function public.redeem_license_key(text, text) from public, anon;
grant execute on function public.redeem_license_key(text, text) to authenticated, service_role;

revoke all on function public.admin_generate_license_keys(integer, integer) from public, anon;
grant execute on function public.admin_generate_license_keys(integer, integer) to authenticated, service_role;

revoke all on function public.admin_revoke_license_key(uuid) from public, anon;
grant execute on function public.admin_revoke_license_key(uuid) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Row Level Security
-- ----------------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.license_keys enable row level security;
alter table public.messages enable row level security;
alter table public.overlays enable row level security;

-- profiles -------------------------------------------------------------------
drop policy if exists "profiles_select_authenticated" on public.profiles;
create policy "profiles_select_authenticated"
  on public.profiles for select
  to authenticated
  using (true);

drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own"
  on public.profiles for update
  to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

-- No INSERT policy: rows are created only by handle_new_user() trigger.
-- No DELETE policy: rows are removed only by auth.users cascade.

-- license_keys: admin only ----------------------------------------------------
drop policy if exists "license_keys_admin_select" on public.license_keys;
create policy "license_keys_admin_select"
  on public.license_keys for select
  to authenticated
  using ((select public.is_admin()));

drop policy if exists "license_keys_admin_insert" on public.license_keys;
create policy "license_keys_admin_insert"
  on public.license_keys for insert
  to authenticated
  with check ((select public.is_admin()));

drop policy if exists "license_keys_admin_update" on public.license_keys;
create policy "license_keys_admin_update"
  on public.license_keys for update
  to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

drop policy if exists "license_keys_admin_delete" on public.license_keys;
create policy "license_keys_admin_delete"
  on public.license_keys for delete
  to authenticated
  using ((select public.is_admin()));

-- messages -------------------------------------------------------------------
drop policy if exists "messages_select_authenticated" on public.messages;
create policy "messages_select_authenticated"
  on public.messages for select
  to authenticated
  using (true);

drop policy if exists "messages_insert_own" on public.messages;
create policy "messages_insert_own"
  on public.messages for insert
  to authenticated
  with check (user_id = (select auth.uid()));

drop policy if exists "messages_update_own" on public.messages;
create policy "messages_update_own"
  on public.messages for update
  to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists "messages_delete_own_or_admin" on public.messages;
create policy "messages_delete_own_or_admin"
  on public.messages for delete
  to authenticated
  using (user_id = (select auth.uid()) or (select public.is_admin()));

-- overlays -------------------------------------------------------------------
drop policy if exists "overlays_select_own" on public.overlays;
create policy "overlays_select_own"
  on public.overlays for select
  to authenticated
  using (user_id = (select auth.uid()) or (select public.is_admin()));

drop policy if exists "overlays_insert_own" on public.overlays;
create policy "overlays_insert_own"
  on public.overlays for insert
  to authenticated
  with check (user_id = (select auth.uid()));

drop policy if exists "overlays_update_own" on public.overlays;
create policy "overlays_update_own"
  on public.overlays for update
  to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists "overlays_delete_own" on public.overlays;
create policy "overlays_delete_own"
  on public.overlays for delete
  to authenticated
  using (user_id = (select auth.uid()));

-- ----------------------------------------------------------------------------
-- Table privileges (new public tables are not auto-exposed to the Data API)
-- Column-level UPDATE on profiles keeps role/tier/premium_until/hwid unwritable
-- by regular users — only SECURITY DEFINER RPCs can change them.
-- ----------------------------------------------------------------------------
revoke all on table public.profiles from anon, authenticated;
grant select on table public.profiles to authenticated;
grant update (username, avatar_url, banner_url, bio, theme_config)
  on table public.profiles to authenticated;

revoke all on table public.license_keys from anon, authenticated;
grant select, insert, update, delete on table public.license_keys to authenticated;

revoke all on table public.messages from anon, authenticated;
grant select, insert, update, delete on table public.messages to authenticated;

revoke all on table public.overlays from anon, authenticated;
grant select, insert, update, delete on table public.overlays to authenticated;

grant all on table public.profiles to service_role;
grant all on table public.license_keys to service_role;
grant all on table public.messages to service_role;
grant all on table public.overlays to service_role;

-- ----------------------------------------------------------------------------
-- Realtime
-- ----------------------------------------------------------------------------
alter table public.overlays replica identity full;

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'messages'
  ) then
    alter publication supabase_realtime add table public.messages;
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'overlays'
  ) then
    alter publication supabase_realtime add table public.overlays;
  end if;
end;
$$;

notify pgrst, 'reload schema';
