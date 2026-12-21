-- bMusicX record shop, phase 2: the private bucket for track audio (docs/RECORD-SHOP.md).
-- Run after 20261221_bmusic_record_audio.sql, as the owner of the storage tables (supabase_storage_admin or
-- supabase_admin): the ordinary postgres role can't add a policy there.
do $$ begin
  if not (select relrowsecurity from pg_class where oid = 'storage.objects'::regclass) then
    raise exception 'row level security is off on storage.objects: sort that out first, this bucket relies on it';
  end if;
end $$;

-- The private bucket: MP3 only, 20 MB a file. Files are reached through short-lived signed links from the server.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('bmusic-records', 'bmusic-records', false, 20971520, array['audio/mpeg'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- Holds even if another app adds a policy that opens every bucket. Other buckets are not affected.
drop policy if exists "bmusic-records is server only" on storage.objects;
create policy "bmusic-records is server only" on storage.objects as restrictive for all to anon, authenticated
  using (bucket_id <> 'bmusic-records') with check (bucket_id <> 'bmusic-records');
