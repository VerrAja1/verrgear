-- ============================================================================
-- VERR GEAR — Fase 3: Studio Overlay (Queue, Donate, Realtime Chat)
-- Tables : stream_configs, donations, play_queue, stream_chat
-- RPC    : get_or_create_stream_config, rotate_stream_token,
--          get_overlay_snapshot (OBS via token), mark_donation_played
-- RLS    : aktif penuh — hanya pemilik akun yang bisa membaca/mengubah data;
--          OBS Browser Source membaca lewat token valid (SECURITY DEFINER RPC).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. stream_configs — token OBS + pengaturan overlay/TTS/alert
-- ----------------------------------------------------------------------------
create table if not exists public.stream_configs (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  stream_key_token text not null unique
    default encode(extensions.gen_random_bytes(16), 'hex'),
  overlay_theme text not null default 'dark'
    check (overlay_theme in ('dark', 'light')),
  alert_duration integer not null default 6
    check (alert_duration between 2 and 30),
  tts_enabled boolean not null default true,
  tts_lang text not null default 'id-ID'
    check (char_length(tts_lang) between 2 and 12),
  tts_rate numeric(3, 2) not null default 1.00
    check (tts_rate between 0.5 and 2.0),
  sound_enabled boolean not null default true,
  priority_queue_enabled boolean not null default true,
  min_priority_amount numeric(12, 2) not null default 50000
    check (min_priority_amount >= 0),
  highlight_donors boolean not null default true,
  spam_filter_enabled boolean not null default true,
  show_queue boolean not null default true,
  show_chat boolean not null default true,
  show_donations boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint stream_configs_token_format
    check (stream_key_token ~ '^[a-z0-9]{24,64}$')
);

drop trigger if exists stream_configs_set_updated_at on public.stream_configs;
create trigger stream_configs_set_updated_at
  before update on public.stream_configs
  for each row execute function public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 2. donations — donasi masuk (webhook Edge Function / test manual)
-- ----------------------------------------------------------------------------
create table if not exists public.donations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  donor_name text not null
    check (char_length(donor_name) between 1 and 80),
  amount numeric(12, 2) not null default 0
    check (amount >= 0),
  currency text not null default 'IDR'
    check (currency ~ '^[A-Za-z]{3,5}$'),
  message text
    check (message is null or char_length(message) <= 500),
  platform text not null default 'custom'
    check (platform in ('saweria', 'sociabuzz', 'trakteer', 'custom')),
  is_played boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists donations_user_created_idx
  on public.donations (user_id, created_at desc);
create index if not exists donations_user_pending_idx
  on public.donations (user_id, is_played) where is_played = false;

-- ----------------------------------------------------------------------------
-- 3. play_queue — antrean mabar / viewer
-- ----------------------------------------------------------------------------
create table if not exists public.play_queue (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  viewer_name text not null
    check (char_length(viewer_name) between 1 and 60),
  game_id_ign text not null default ''
    check (char_length(game_id_ign) <= 60),
  tier text not null default 'regular'
    check (tier in ('regular', 'priority')),
  status text not null default 'waiting'
    check (status in ('waiting', 'playing', 'done')),
  position integer not null default 0,
  created_at timestamptz not null default now()
);

create index if not exists play_queue_user_position_idx
  on public.play_queue (user_id, status, position, created_at);

-- ----------------------------------------------------------------------------
-- 4. stream_chat — feed chat bersih untuk overlay (filter spam di client)
-- ----------------------------------------------------------------------------
create table if not exists public.stream_chat (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  author_name text not null
    check (char_length(author_name) between 1 and 60),
  content text not null
    check (char_length(content) between 1 and 500),
  platform text not null default 'custom'
    check (platform in ('twitch', 'youtube', 'tiktok', 'kick', 'custom')),
  created_at timestamptz not null default now()
);

create index if not exists stream_chat_user_created_idx
  on public.stream_chat (user_id, created_at desc);

-- ----------------------------------------------------------------------------
-- RPC: ambil / buat stream config milik user yang sedang login
-- ----------------------------------------------------------------------------
create or replace function public.get_or_create_stream_config()
returns public.stream_configs
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_row public.stream_configs;
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = '28000';
  end if;

  insert into public.stream_configs (user_id)
  values (v_uid)
  on conflict (user_id) do nothing;

  select * into v_row from public.stream_configs where user_id = v_uid;
  return v_row;
end;
$$;

-- ----------------------------------------------------------------------------
-- RPC: rotasi token overlay (URL OBS lama langsung tidak berlaku)
-- ----------------------------------------------------------------------------
create or replace function public.rotate_stream_token()
returns public.stream_configs
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_row public.stream_configs;
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = '28000';
  end if;

  insert into public.stream_configs (user_id)
  values (v_uid)
  on conflict (user_id) do nothing;

  update public.stream_configs
     set stream_key_token = encode(extensions.gen_random_bytes(16), 'hex')
   where user_id = v_uid
   returning * into v_row;

  return v_row;
end;
$$;

-- ----------------------------------------------------------------------------
-- RPC: snapshot overlay untuk OBS Browser Source (validasi token)
-- Mengembalikan config + queue aktif + donasi terbaru + chat bersih.
-- ----------------------------------------------------------------------------
create or replace function public.get_overlay_snapshot(p_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_cfg public.stream_configs;
  v_queue jsonb;
  v_donations jsonb;
  v_messages jsonb;
begin
  if p_token is null or char_length(trim(p_token)) = 0 then
    raise exception 'INVALID_OVERLAY_TOKEN' using errcode = '28000';
  end if;

  select * into v_cfg
  from public.stream_configs sc
  where sc.stream_key_token = trim(p_token);

  if not found then
    raise exception 'INVALID_OVERLAY_TOKEN' using errcode = '28000';
  end if;

  select coalesce(jsonb_agg(to_jsonb(q) - 'ord' order by q.ord), '[]'::jsonb)
    into v_queue
  from (
    select pq.id, pq.viewer_name, pq.game_id_ign, pq.tier, pq.status,
           pq.position, pq.created_at,
           row_number() over (
             order by case pq.status when 'playing' then 0 else 1 end,
                      pq.position asc,
                      pq.created_at asc
           ) as ord
    from public.play_queue pq
    where pq.user_id = v_cfg.user_id
      and pq.status <> 'done'
    order by ord
    limit 50
  ) q;

  select coalesce(jsonb_agg(to_jsonb(d) order by d.created_at desc), '[]'::jsonb)
    into v_donations
  from (
    select dn.id, dn.donor_name, dn.amount, dn.currency, dn.message,
           dn.platform, dn.is_played, dn.created_at
    from public.donations dn
    where dn.user_id = v_cfg.user_id
    order by dn.created_at desc
    limit 25
  ) d;

  select coalesce(jsonb_agg(to_jsonb(m) order by m.created_at asc), '[]'::jsonb)
    into v_messages
  from (
    select c.id, c.author_name as username, c.content, c.platform, c.created_at,
           exists (
             select 1 from public.donations dn
             where dn.user_id = v_cfg.user_id
               and lower(dn.donor_name) = lower(c.author_name)
           ) as is_donor
    from (
      select sc.*
      from public.stream_chat sc
      where sc.user_id = v_cfg.user_id
      order by sc.created_at desc
      limit 30
    ) c
    order by c.created_at asc
  ) m;

  return jsonb_build_object(
    'config', jsonb_build_object(
      'overlay_theme', v_cfg.overlay_theme,
      'alert_duration', v_cfg.alert_duration,
      'tts_enabled', v_cfg.tts_enabled,
      'tts_lang', v_cfg.tts_lang,
      'tts_rate', v_cfg.tts_rate,
      'sound_enabled', v_cfg.sound_enabled,
      'priority_queue_enabled', v_cfg.priority_queue_enabled,
      'min_priority_amount', v_cfg.min_priority_amount,
      'highlight_donors', v_cfg.highlight_donors,
      'spam_filter_enabled', v_cfg.spam_filter_enabled,
      'show_queue', v_cfg.show_queue,
      'show_chat', v_cfg.show_chat,
      'show_donations', v_cfg.show_donations
    ),
    'queue', v_queue,
    'donations', v_donations,
    'messages', v_messages
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- RPC: tandai donasi sudah ditampilkan (dipanggil overlay via token valid)
-- ----------------------------------------------------------------------------
create or replace function public.mark_donation_played(
  p_token text,
  p_donation_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
begin
  if p_token is null or char_length(trim(p_token)) = 0 then
    raise exception 'INVALID_OVERLAY_TOKEN' using errcode = '28000';
  end if;

  select sc.user_id into v_uid
  from public.stream_configs sc
  where sc.stream_key_token = trim(p_token);

  if v_uid is null then
    raise exception 'INVALID_OVERLAY_TOKEN' using errcode = '28000';
  end if;

  update public.donations d
     set is_played = true
   where d.id = p_donation_id
     and d.user_id = v_uid;

  return found;
end;
$$;

-- ----------------------------------------------------------------------------
-- Function privileges
-- ----------------------------------------------------------------------------
revoke all on function public.get_or_create_stream_config() from public, anon;
grant execute on function public.get_or_create_stream_config() to authenticated, service_role;

revoke all on function public.rotate_stream_token() from public, anon;
grant execute on function public.rotate_stream_token() to authenticated, service_role;

revoke all on function public.get_overlay_snapshot(text) from public;
grant execute on function public.get_overlay_snapshot(text) to anon, authenticated, service_role;

revoke all on function public.mark_donation_played(text, uuid) from public;
grant execute on function public.mark_donation_played(text, uuid) to anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Row Level Security
-- ----------------------------------------------------------------------------
alter table public.stream_configs enable row level security;
alter table public.donations enable row level security;
alter table public.play_queue enable row level security;
alter table public.stream_chat enable row level security;

-- stream_configs -------------------------------------------------------------
drop policy if exists "stream_configs_select_own" on public.stream_configs;
create policy "stream_configs_select_own"
  on public.stream_configs for select
  to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists "stream_configs_insert_own" on public.stream_configs;
create policy "stream_configs_insert_own"
  on public.stream_configs for insert
  to authenticated
  with check (user_id = (select auth.uid()));

drop policy if exists "stream_configs_update_own" on public.stream_configs;
create policy "stream_configs_update_own"
  on public.stream_configs for update
  to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- donations ------------------------------------------------------------------
drop policy if exists "donations_select_own" on public.donations;
create policy "donations_select_own"
  on public.donations for select
  to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists "donations_insert_own" on public.donations;
create policy "donations_insert_own"
  on public.donations for insert
  to authenticated
  with check (user_id = (select auth.uid()));

drop policy if exists "donations_update_own" on public.donations;
create policy "donations_update_own"
  on public.donations for update
  to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists "donations_delete_own" on public.donations;
create policy "donations_delete_own"
  on public.donations for delete
  to authenticated
  using (user_id = (select auth.uid()));

-- play_queue -----------------------------------------------------------------
drop policy if exists "play_queue_select_own" on public.play_queue;
create policy "play_queue_select_own"
  on public.play_queue for select
  to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists "play_queue_insert_own" on public.play_queue;
create policy "play_queue_insert_own"
  on public.play_queue for insert
  to authenticated
  with check (user_id = (select auth.uid()));

drop policy if exists "play_queue_update_own" on public.play_queue;
create policy "play_queue_update_own"
  on public.play_queue for update
  to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists "play_queue_delete_own" on public.play_queue;
create policy "play_queue_delete_own"
  on public.play_queue for delete
  to authenticated
  using (user_id = (select auth.uid()));

-- stream_chat ----------------------------------------------------------------
drop policy if exists "stream_chat_select_own" on public.stream_chat;
create policy "stream_chat_select_own"
  on public.stream_chat for select
  to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists "stream_chat_insert_own" on public.stream_chat;
create policy "stream_chat_insert_own"
  on public.stream_chat for insert
  to authenticated
  with check (user_id = (select auth.uid()));

drop policy if exists "stream_chat_update_own" on public.stream_chat;
create policy "stream_chat_update_own"
  on public.stream_chat for update
  to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists "stream_chat_delete_own" on public.stream_chat;
create policy "stream_chat_delete_own"
  on public.stream_chat for delete
  to authenticated
  using (user_id = (select auth.uid()));

-- ----------------------------------------------------------------------------
-- Table privileges
-- anon tidak punya akses tabel sama sekali — OBS hanya lewat RPC snapshot.
-- Token overlay & user_id tidak bisa diubah langsung oleh client (rotasi via RPC).
-- ----------------------------------------------------------------------------
revoke all on table public.stream_configs from anon, authenticated;
grant select on table public.stream_configs to authenticated;
grant update (
  overlay_theme, alert_duration, tts_enabled, tts_lang, tts_rate, sound_enabled,
  priority_queue_enabled, min_priority_amount, highlight_donors, spam_filter_enabled,
  show_queue, show_chat, show_donations
) on table public.stream_configs to authenticated;

revoke all on table public.donations from anon, authenticated;
grant select, insert, update, delete on table public.donations to authenticated;

revoke all on table public.play_queue from anon, authenticated;
grant select, insert, update, delete on table public.play_queue to authenticated;

revoke all on table public.stream_chat from anon, authenticated;
grant select, insert, update, delete on table public.stream_chat to authenticated;

grant all on table public.stream_configs to service_role;
grant all on table public.donations to service_role;
grant all on table public.play_queue to service_role;
grant all on table public.stream_chat to service_role;

-- ----------------------------------------------------------------------------
-- Realtime (butuh replica identity full agar event DELETE/UPDATE membawa data lama)
-- ----------------------------------------------------------------------------
alter table public.stream_configs replica identity full;
alter table public.donations replica identity full;
alter table public.play_queue replica identity full;
alter table public.stream_chat replica identity full;

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'donations'
  ) then
    alter publication supabase_realtime add table public.donations;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'play_queue'
  ) then
    alter publication supabase_realtime add table public.play_queue;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'stream_chat'
  ) then
    alter publication supabase_realtime add table public.stream_chat;
  end if;
end;
$$;

notify pgrst, 'reload schema';
