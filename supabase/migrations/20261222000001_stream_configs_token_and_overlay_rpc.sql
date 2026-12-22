-- ============================================================================
-- Studio Overlay — stream_configs token repair + overlay snapshot RPCs
-- ============================================================================
--
-- Findings this migration fixes (audited against the live project):
--
-- 1. `stream_token` and `webhook_token` were `NOT NULL` with **no default**, but
--    `get_or_create_stream_config()` inserts only `(user_id)`. Every call for a
--    user without a row therefore raised
--        null value in column "stream_token" violates not-null constraint
--    which is exactly why the Studio Overlay page sat on "Menunggu token…":
--    the RPC never returned, `config` stayed null, `webhookUrl` stayed empty.
--
-- 2. `rotate_stream_token()` rotated `stream_token` + `webhook_token` but never
--    `stream_key_token`, and `stream_key_token` is the column the
--    `donation-webhook` edge function authenticates against and the one the UI
--    builds the webhook URL from. Pressing "Rotate Token" changed a credential
--    nothing reads, so the real token never rotated.
--
-- 3. `rotate_stream_token()` returned TABLE(stream_token, webhook_token,
--    updated_at), while `src/lib/database.types.ts` declares it returns a
--    `stream_configs` Row and the page does `setConfig(data)`. After a rotate the
--    page replaced its config with an object lacking `stream_key_token`, blanking
--    the webhook URL.
--
-- 4. SECURITY: policy "Public can read stream_configs by token" was
--    `SELECT` / role `public` / `USING (true)` with `GRANT SELECT TO anon` — any
--    holder of the publishable anon key could dump every creator's webhook
--    token. The same `USING (true)` pattern existed on `donations`,
--    `play_queue` and `stream_chat`.
--
-- 5. `get_overlay_snapshot(p_token)` and `mark_donation_played(p_token,
--    p_donation_id)` were declared in `database.types.ts` and called by
--    `StudioOverlayWindow.tsx` / the exported OBS HTML, but did not exist in the
--    database at all, so the overlay could never receive a donation.
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1. Give the token columns real defaults and backfill anything empty.
-- ---------------------------------------------------------------------------
alter table public.stream_configs
  alter column stream_token set default replace(gen_random_uuid()::text, '-', '');

alter table public.stream_configs
  alter column webhook_token
  set default ('sbwhook-' || replace(gen_random_uuid()::text, '-', ''));

update public.stream_configs
   set stream_token = replace(gen_random_uuid()::text, '-', '')
 where stream_token is null or btrim(stream_token) = '';

update public.stream_configs
   set webhook_token = 'sbwhook-' || replace(gen_random_uuid()::text, '-', '')
 where webhook_token is null or btrim(webhook_token) = '';

update public.stream_configs
   set stream_key_token = encode(gen_random_bytes(24), 'hex')
 where stream_key_token is null or btrim(stream_key_token) = '';

-- ---------------------------------------------------------------------------
-- 2. get_or_create_stream_config: tolerate a concurrent insert instead of
--    failing on the unique(user_id) constraint.
-- ---------------------------------------------------------------------------
create or replace function public.get_or_create_stream_config()
returns public.stream_configs
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_user_id uuid := auth.uid();
  v_config public.stream_configs;
begin
  if v_user_id is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  insert into public.stream_configs (user_id)
  values (v_user_id)
  on conflict (user_id) do nothing;

  select * into v_config
  from public.stream_configs
  where user_id = v_user_id;

  if not found then
    raise exception 'stream_configs tidak bisa dibuat untuk user %', v_user_id
      using errcode = '42501';
  end if;

  return v_config;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. rotate_stream_token: rotate every token column, return the full row.
--    The return type changes from TABLE(...) to stream_configs, which Postgres
--    does not allow via CREATE OR REPLACE, so drop first.
-- ---------------------------------------------------------------------------
drop function if exists public.rotate_stream_token();

create function public.rotate_stream_token()
returns public.stream_configs
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.stream_configs;
  v_stream text := replace(gen_random_uuid()::text, '-', '')
                 || substr(replace(gen_random_uuid()::text, '-', ''), 1, 16);
  v_webhook text := 'sbwhook-' || replace(gen_random_uuid()::text, '-', '');
  v_key text := encode(gen_random_bytes(24), 'hex');
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  insert into public.stream_configs as sc
    (user_id, stream_token, webhook_token, stream_key_token)
  values
    (v_uid, v_stream, v_webhook, v_key)
  on conflict (user_id) do update
    set stream_token     = excluded.stream_token,
        webhook_token    = excluded.webhook_token,
        stream_key_token = excluded.stream_key_token,
        updated_at       = now()
  returning * into v_row;

  return v_row;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. RLS: owner-scoped only. The wildcard `USING (true)` reads were the hole.
-- ---------------------------------------------------------------------------
drop policy if exists "Public can read stream_configs by token" on public.stream_configs;
drop policy if exists "Users can manage own stream_configs" on public.stream_configs;
drop policy if exists "stream_configs_owner_all" on public.stream_configs;
drop policy if exists "stream_configs_insert_own" on public.stream_configs;
drop policy if exists "stream_configs_select_own" on public.stream_configs;
drop policy if exists "stream_configs_update_own" on public.stream_configs;

create policy stream_configs_select_own
  on public.stream_configs for select
  to authenticated
  using (auth.uid() = user_id);

create policy stream_configs_insert_own
  on public.stream_configs for insert
  to authenticated
  with check (auth.uid() = user_id);

create policy stream_configs_update_own
  on public.stream_configs for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create policy stream_configs_delete_own
  on public.stream_configs for delete
  to authenticated
  using (auth.uid() = user_id);

-- Same wildcard-read bug on the three overlay data tables. The token-scoped
-- `get_overlay_snapshot` RPC below is the supported public read path.
drop policy if exists "Public can read donations for overlay" on public.donations;
drop policy if exists "Public can read play_queue for overlay" on public.play_queue;
drop policy if exists "Public can read stream_chat for overlay" on public.stream_chat;

drop policy if exists "Users can manage own donations" on public.donations;
drop policy if exists "donations_owner_all" on public.donations;
create policy donations_owner_all
  on public.donations for all
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users can manage own play_queue" on public.play_queue;
drop policy if exists "play_queue_owner_all" on public.play_queue;
create policy play_queue_owner_all
  on public.play_queue for all
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users can manage own stream_chat" on public.stream_chat;
drop policy if exists "stream_chat_owner_all" on public.stream_chat;
create policy stream_chat_owner_all
  on public.stream_chat for all
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- 5. Grants: anon never touches the token table directly.
-- ---------------------------------------------------------------------------
revoke all on public.stream_configs from anon;
grant select, insert, update, delete on public.stream_configs to authenticated;
grant all on public.stream_configs to service_role;

revoke all on function public.rotate_stream_token() from public;
revoke all on function public.rotate_stream_token() from anon;
grant execute on function public.rotate_stream_token() to authenticated, service_role;

revoke all on function public.get_or_create_stream_config() from public;
revoke all on function public.get_or_create_stream_config() from anon;
grant execute on function public.get_or_create_stream_config() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. The missing overlay RPCs.
--
--    These are the only public entry points: they take a token, resolve the
--    owning user server-side, and return only that user's rows. The token is
--    compared against all three columns so an overlay opened with any of them
--    keeps working.
-- ---------------------------------------------------------------------------
create or replace function public.get_overlay_snapshot(p_token text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_cfg public.stream_configs;
  v_result jsonb;
begin
  if p_token is null or length(btrim(p_token)) < 8 then
    raise exception 'Token overlay tidak valid' using errcode = '22023';
  end if;

  select * into v_cfg
  from public.stream_configs
  where stream_key_token = p_token
     or webhook_token = p_token
     or stream_token = p_token
  limit 1;

  if not found then
    raise exception 'Token overlay tidak dikenali' using errcode = '42501';
  end if;

  v_result := jsonb_build_object(
    'config', jsonb_build_object(
      'overlay_theme', v_cfg.overlay_theme,
      'alert_duration', v_cfg.alert_duration,
      'tts_enabled', v_cfg.tts_enabled,
      'tts_lang', v_cfg.tts_lang,
      'tts_rate', v_cfg.tts_rate,
      'sound_enabled', v_cfg.sound_enabled,
      'highlight_donors', v_cfg.highlight_donors,
      'spam_filter_enabled', v_cfg.spam_filter_enabled,
      'show_queue', v_cfg.show_queue,
      'show_chat', v_cfg.show_chat,
      'show_donations', v_cfg.show_donations
    ),
    'queue', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', q.id,
               'viewer_name', q.viewer_name,
               'game_id_ign', q.game_id_ign,
               'tier', q.tier,
               'status', q.status)
             order by q.priority_order desc, q.created_at asc)
      from (
        select id, viewer_name, game_id_ign, tier, status, priority_order, created_at
        from public.play_queue
        where user_id = v_cfg.user_id
          and status <> 'done'
        order by priority_order desc, created_at asc
        limit 20
      ) q
    ), '[]'::jsonb),
    'donations', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', d.id,
               'donor_name', d.donor_name,
               'amount', d.amount,
               'currency', d.currency,
               'message', d.message,
               'is_played', d.is_played)
             order by d.created_at desc)
      from (
        select id, donor_name, amount, currency, message, is_played, created_at
        from public.donations
        where user_id = v_cfg.user_id
          and is_played = false
        order by created_at desc
        limit 20
      ) d
    ), '[]'::jsonb),
    'messages', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', m.id,
               'username', m.sender_name,
               'content', m.message,
               'is_donor', m.is_donator)
             order by m.created_at desc)
      from (
        select id, sender_name, message, is_donator, created_at
        from public.stream_chat
        where user_id = v_cfg.user_id
        order by created_at desc
        limit 50
      ) m
    ), '[]'::jsonb)
  );

  return v_result;
end;
$$;

create or replace function public.mark_donation_played(p_token text, p_donation_id uuid)
returns boolean
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_uid uuid;
begin
  select user_id into v_uid
  from public.stream_configs
  where stream_key_token = p_token
     or webhook_token = p_token
     or stream_token = p_token
  limit 1;

  if v_uid is null then
    raise exception 'Token overlay tidak dikenali' using errcode = '42501';
  end if;

  update public.donations
     set is_played = true
   where id = p_donation_id
     and user_id = v_uid;

  return found;
end;
$$;

revoke all on function public.get_overlay_snapshot(text) from public;
grant execute on function public.get_overlay_snapshot(text) to anon, authenticated, service_role;

revoke all on function public.mark_donation_played(text, uuid) from public;
grant execute on function public.mark_donation_played(text, uuid) to anon, authenticated, service_role;

commit;