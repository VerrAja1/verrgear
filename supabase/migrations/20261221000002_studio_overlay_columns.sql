-- ============================================================================
-- VERR GEAR — Studio Overlay: column sync + policy cleanup
-- ============================================================================
-- Kenapa migrasi ini ada
-- ----------------------
-- Dua file lama (`004_final_pc_schema.sql`, `004_fix_studio_overlay_columns.sql`)
-- diberi prefix numerik. Supabase CLI menjalankan migrasi secara LEXICOGRAPHIC,
-- jadi `004_*` dieksekusi SEBELUM `20261221000000_init_verrgear_schema.sql` dan
-- `20261221000001_studio_overlay.sql` — artinya `ALTER TABLE public.stream_configs`
-- menabrak tabel yang belum ada dan `db push` gagal total.
--
-- File ini menggantikan keduanya, dijalankan setelah tabel Studio Overlay dibuat,
-- dan aman dijalankan berulang (idempoten). Isinya:
--   1. Kolom custom alert + queue tier yang dipakai UI (`alert_config`,
--      `queue_tiers`, `show_alert`) dan kolom tier di `play_queue`.
--   2. Grant kolom yang sesuai — `20261221000001` hanya memberi GRANT UPDATE
--      untuk kolom yang sudah ada saat itu, jadi menambah kolom tanpa menambah
--      grant membuat update dari client ditolak dengan "permission denied".
--   3. Membersihkan policy duplikat `*_owner_all` sisa file 004 lama.
--   4. Bucket `overlay-assets` + policy storage yang mengikat objek ke folder
--      pemiliknya (bukan "semua user authenticated boleh menulis apa saja").
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. stream_configs — pengaturan alert card & daftar tier antrean
-- ----------------------------------------------------------------------------
alter table public.stream_configs
  add column if not exists show_alert boolean not null default true,
  add column if not exists queue_tiers jsonb not null default '[
    {"id":"tier-reguler","name":"Reguler","min_amount":5000,"priority_order":1,"color":"#38bdf8"},
    {"id":"tier-vip","name":"VIP Fast-Track","min_amount":15000,"priority_order":2,"color":"#a855f7"},
    {"id":"tier-sultan","name":"Sultan Carry","min_amount":50000,"priority_order":3,"color":"#facc15"}
  ]'::jsonb,
  add column if not exists alert_config jsonb not null default '{}'::jsonb;

-- `004_fix_studio_overlay_columns.sql` memakai default '["regular","priority"]'
-- (array of string) sementara UI membaca array of OBJECT. Kalau baris lama masih
-- memakai bentuk string, ganti ke bentuk objek supaya parseQueueTiers tidak
-- diam-diam jatuh ke default lokal dan menimpa pilihan user.
update public.stream_configs
   set queue_tiers = '[
         {"id":"tier-reguler","name":"Reguler","min_amount":5000,"priority_order":1,"color":"#38bdf8"},
         {"id":"tier-vip","name":"VIP Fast-Track","min_amount":15000,"priority_order":2,"color":"#a855f7"},
         {"id":"tier-sultan","name":"Sultan Carry","min_amount":50000,"priority_order":3,"color":"#facc15"}
       ]'::jsonb
 where jsonb_typeof(queue_tiers) = 'array'
   and (
     queue_tiers = '["regular","priority"]'::jsonb
     or jsonb_array_length(queue_tiers) = 0
     or jsonb_typeof(queue_tiers -> 0) = 'string'
   );

-- ----------------------------------------------------------------------------
-- 2. play_queue — kolom tier kustom
-- ----------------------------------------------------------------------------
alter table public.play_queue
  add column if not exists tier_name text not null default 'Reguler',
  add column if not exists tier_color text not null default '#38bdf8',
  add column if not exists priority_order integer not null default 1,
  add column if not exists donation_amount numeric(12, 2) not null default 0;

create index if not exists play_queue_priority_idx
  on public.play_queue (user_id, status, priority_order desc, created_at asc);

-- ----------------------------------------------------------------------------
-- 3. Grant kolom untuk stream_configs
-- ----------------------------------------------------------------------------
-- Update tetap dibatasi ke kolom yang boleh disentuh client: `stream_key_token`
-- dan `user_id` TIDAK pernah masuk daftar ini (rotasi token hanya lewat RPC).
grant update (show_alert, queue_tiers, alert_config)
  on table public.stream_configs to authenticated;

-- ----------------------------------------------------------------------------
-- 4. Buang policy duplikat sisa migrasi 004 lama
-- ----------------------------------------------------------------------------
-- Policy `*_owner_all` (FOR ALL) dan policy granular `*_select_own` /
-- `*_insert_own` / ... sama-sama membatasi ke pemilik, jadi tidak ada
-- eskalasi — tapi punya dua policy permisif untuk perintah yang sama membuat
-- audit RLS membingungkan dan sulit diprediksi. Hapus hanya kalau policy
-- pengganti yang benar-benar ada, supaya database yang belum pernah menjalankan
-- migrasi timestamped tidak kehilangan proteksi.
do $$
declare
  r record;
begin
  for r in
    select * from (values
      ('stream_configs', 'stream_configs_owner_all', 'stream_configs_update_own'),
      ('play_queue',     'play_queue_owner_all',     'play_queue_update_own'),
      ('donations',      'donations_owner_all',      'donations_update_own'),
      ('stream_chat',    'stream_chat_owner_all',    'stream_chat_update_own')
    ) as v(tbl, dup, keeper)
  loop
    if exists (
         select 1 from pg_policies
          where schemaname = 'public' and tablename = r.tbl and policyname = r.keeper
       )
       and exists (
         select 1 from pg_policies
          where schemaname = 'public' and tablename = r.tbl and policyname = r.dup
       )
    then
      execute format('drop policy %I on public.%I', r.dup, r.tbl);
      raise notice 'VERRGEAR: dropped duplicate policy %.%', r.tbl, r.dup;
    end if;
  end loop;
end
$$;

-- ----------------------------------------------------------------------------
-- 5. Storage: bucket gambar/GIF custom alert
-- ----------------------------------------------------------------------------
-- Path upload dari app: `${auth.uid()}/alert-bg-<timestamp>.<ext>`.
-- Policy lama (`overlay_assets_auth_write`, sisa 004) hanya mengecek
-- `bucket_id` sehingga user A bisa menimpa file user B. Diganti policy yang
-- mengunci segmen folder pertama ke auth.uid().
do $$
begin
  insert into storage.buckets (id, name, public)
  values ('overlay-assets', 'overlay-assets', true)
  on conflict (id) do nothing;

  drop policy if exists overlay_assets_auth_write on storage.objects;

  if not exists (
    select 1 from pg_policies
     where schemaname = 'storage' and tablename = 'objects'
       and policyname = 'overlay_assets_public_read'
  ) then
    create policy overlay_assets_public_read on storage.objects
      for select using (bucket_id = 'overlay-assets');
  end if;

  if not exists (
    select 1 from pg_policies
     where schemaname = 'storage' and tablename = 'objects'
       and policyname = 'overlay_assets_owner_insert'
  ) then
    create policy overlay_assets_owner_insert on storage.objects
      for insert to authenticated
      with check (
        bucket_id = 'overlay-assets'
        and (storage.foldername(name))[1] = (select auth.uid())::text
      );
  end if;

  if not exists (
    select 1 from pg_policies
     where schemaname = 'storage' and tablename = 'objects'
       and policyname = 'overlay_assets_owner_update'
  ) then
    create policy overlay_assets_owner_update on storage.objects
      for update to authenticated
      using (
        bucket_id = 'overlay-assets'
        and (storage.foldername(name))[1] = (select auth.uid())::text
      )
      with check (
        bucket_id = 'overlay-assets'
        and (storage.foldername(name))[1] = (select auth.uid())::text
      );
  end if;

  if not exists (
    select 1 from pg_policies
     where schemaname = 'storage' and tablename = 'objects'
       and policyname = 'overlay_assets_owner_delete'
  ) then
    create policy overlay_assets_owner_delete on storage.objects
      for delete to authenticated
      using (
        bucket_id = 'overlay-assets'
        and (storage.foldername(name))[1] = (select auth.uid())::text
      );
  end if;
exception
  when insufficient_privilege then
    -- Role yang menjalankan migrasi tidak memiliki `storage.objects`.
    -- Jangan batalkan migrasi inti hanya karena bagian storage: beri peringatan
    -- yang jelas supaya policy-nya bisa dibuat manual dari Dashboard.
    raise notice 'VERRGEAR: tidak punya hak pada storage.objects — buat policy bucket overlay-assets manual.';
end
$$;

-- ----------------------------------------------------------------------------
-- 6. Reload cache PostgREST supaya kolom baru langsung terlihat
-- ----------------------------------------------------------------------------
notify pgrst, 'reload schema';