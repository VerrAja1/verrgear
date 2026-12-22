-- ============================================================================
-- Studio Overlay — revoke anon table grants on overlay data tables
-- ============================================================================
--
-- The previous migration dropped the wildcard `USING (true)` read policies from
-- `donations`, `play_queue` and `stream_chat`, which left anon with a SELECT
-- grant but no policy, so anon reads returned an empty set instead of failing.
--
-- That is safe today but fragile: the moment anyone adds a permissive policy to
-- these tables, `anon` — a role whose key ships inside the desktop binary —
-- regains read access to every creator's donations and chat.
--
-- The only public read path the overlay uses is `get_overlay_snapshot(p_token)`
-- / `mark_donation_played(p_token, p_donation_id)`, both SECURITY DEFINER and
-- token-scoped, so removing the table grants breaks nothing and makes the
-- exposure structurally impossible.
-- ============================================================================

begin;

revoke all on public.donations from anon;
revoke all on public.play_queue from anon;
revoke all on public.stream_chat from anon;

grant select, insert, update, delete on public.donations to authenticated;
grant select, insert, update, delete on public.play_queue to authenticated;
grant select, insert, update, delete on public.stream_chat to authenticated;

grant all on public.donations to service_role;
grant all on public.play_queue to service_role;
grant all on public.stream_chat to service_role;

commit;