-- ============================================================================
-- Harden the two remaining wildcard-read policies
-- ============================================================================
--
-- Audit of the live project after
-- 20261222000001_stream_configs_token_and_overlay_rpc found two `USING (true)`
-- SELECT policies left over from the first schema:
--
-- 1. `profiles_select_authenticated` — SELECT / authenticated / `USING (true)`.
--    `public.profiles` carries a `hwid` column. A device fingerprint is not
--    public data, so *any* signed-in account could read every other account's
--    HWID (plus role, tier and premium_until) by asking for the table directly,
--    even though the app only ever reads its own row through `get_my_profile()`.
--
-- 2. `messages_select_authenticated` — same shape on `public.messages`, so every
--    signed-in account could read every other account's direct messages. The app
--    does not read this table at all (the overlay reads `stream_chat` through
--    `get_overlay_snapshot`), so tightening it removes a leak with no functional
--    cost.
--
-- The public read path for profile cards is `public.profile_cards`, a view that
-- projects only the columns that are actually meant to be shared and never
-- exposes `hwid`. It is deliberately a view rather than a policy so the safe
-- column list is enforced by the schema rather than by every caller.
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1. profiles: own row (or admin) only.
-- ---------------------------------------------------------------------------
drop policy if exists "profiles_select_authenticated" on public.profiles;
drop policy if exists profiles_select_own on public.profiles;

create policy profiles_select_own
  on public.profiles for select
  to authenticated
  using (id = auth.uid() or (select public.is_admin()));

-- Keep the table grant, but nothing outside the owner row is reachable.
grant select on public.profiles to authenticated;

-- ---------------------------------------------------------------------------
-- 2. messages: own rows (or admin) only.
-- ---------------------------------------------------------------------------
drop policy if exists "messages_select_authenticated" on public.messages;
drop policy if exists messages_select_own_or_admin on public.messages;

create policy messages_select_own_or_admin
  on public.messages for select
  to authenticated
  using (user_id = auth.uid() or (select public.is_admin()));

-- ---------------------------------------------------------------------------
-- 3. The shareable profile projection.
--
--    `security_invoker = false` is NOT used: the view must run as its owner so it
--    can project other users' *public* columns while the base table stays locked
--    down. Every exposed column is intentionally public; `hwid` and any future
--    credential column is simply not listed.
-- ---------------------------------------------------------------------------
create or replace view public.profile_cards
with (security_invoker = off) as
select
  id,
  username,
  role,
  tier,
  avatar_url,
  banner_url,
  bio,
  created_at
from public.profiles;

revoke all on public.profile_cards from public;
revoke all on public.profile_cards from anon;
-- Supabase's default privileges hand `authenticated` every verb on new relations.
-- The view is a projection, not a write surface, so keep only SELECT.
revoke insert, update, delete, truncate, references, trigger
  on public.profile_cards from authenticated, anon, public;
grant select on public.profile_cards to authenticated, service_role;

comment on view public.profile_cards is
  'Public projection of public.profiles. Never add hwid or any credential column here.';

-- ---------------------------------------------------------------------------
-- 4. Supabase's helper event trigger had PUBLIC execute. No client role needs it.
-- ---------------------------------------------------------------------------
revoke all on function public.rls_auto_enable() from public;
revoke all on function public.rls_auto_enable() from anon;
revoke all on function public.rls_auto_enable() from authenticated;

commit;