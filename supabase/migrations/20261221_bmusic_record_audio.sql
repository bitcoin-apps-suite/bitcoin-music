-- bMusicX record shop, phase 2 (docs/RECORD-SHOP.md): track audio, review before sale, private storage.
-- Needs 20261220_bmusic_records.sql first. Service-role only, like the tables it extends.

alter table bmx_records drop constraint if exists bmx_records_status_check;
alter table bmx_records add constraint bmx_records_status_check
  check (status in ('draft', 'review', 'on_sale', 'closed', 'removed'));
alter table bmx_records
  add column if not exists revision int not null default 0,       -- goes up at every submission; a decision names the one it is about
  add column if not exists submitted_at timestamptz,
  add column if not exists reviewed_at timestamptz,
  add column if not exists reviewed_by text,                      -- the reviewer's identity key. PRIVATE.
  add column if not exists review_note text check (char_length(review_note) <= 300),  -- shown to the artist
  add column if not exists updated_at timestamptz not null default now();

-- audio_refs: { "<track number>": { path, bytes, seconds, preview: [first byte, last byte] } }
create or replace function bmx_audio_complete(p_refs jsonb, p_tracks jsonb)
returns boolean language sql immutable set search_path = public as $$
  select coalesce(bool_and(coalesce(p_refs ? n::text, false)), false)
  from generate_series(1, coalesce(jsonb_array_length(p_tracks), 1)) n
$$;

-- The rules that hold whatever the server does: which status may follow which, no sale without audio, and nothing a
-- reviewer listened to or a copy carries can change once the release has left draft.
create or replace function bmx_records_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.status <> old.status and (old.status || '>' || new.status) not in
     ('draft>review', 'review>on_sale', 'review>draft', 'review>removed', 'on_sale>closed', 'on_sale>removed', 'closed>removed')
  then raise exception 'a record cannot go from % to %', old.status, new.status; end if;

  if old.status <> 'draft' and
     (new.kind, new.title, new.artist_name, new.artist_identity_key, new.artist_payout_script, new.cover_url, new.audio_refs, new.tracks, new.run_size)
     is distinct from
     (old.kind, old.title, old.artist_name, old.artist_identity_key, old.artist_payout_script, old.cover_url, old.audio_refs, old.tracks, old.run_size)
  then raise exception 'a record cannot be edited after it leaves draft'; end if;

  if old.status = 'draft' and new.status = 'review' then
    if not bmx_audio_complete(new.audio_refs, new.tracks) then raise exception 'every track needs its audio first'; end if;
    new.revision := old.revision + 1;
    new.submitted_at := now();
    new.review_note := null;
  end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists bmx_records_guard on bmx_records;
create trigger bmx_records_guard before update on bmx_records for each row execute function bmx_records_guard();

-- One row per upload link handed out, so disk use can be capped and unused files cleaned up.
-- open: link given; used: checked and in audio_refs; dead: replaced, bad or abandoned, waiting to be deleted.
create table if not exists bmx_record_uploads (
  id uuid primary key,
  release_id uuid references bmx_records (id) on delete set null,
  track_no int not null check (track_no >= 1),
  artist_identity_key text not null,
  path text not null unique,
  bytes bigint not null check (bytes > 0),   -- the largest it could be until checked, then the real size
  state text not null default 'open' check (state in ('open', 'used', 'dead')),
  created_at timestamptz not null default now()
);
create index if not exists bmx_record_uploads_release on bmx_record_uploads (release_id, track_no);
create index if not exists bmx_record_uploads_artist on bmx_record_uploads (artist_identity_key);
create index if not exists bmx_record_uploads_cleanup on bmx_record_uploads (created_at) where state <> 'used' or release_id is null;
alter table bmx_record_uploads enable row level security;
revoke all on bmx_record_uploads from anon, authenticated;
grant select, insert, update, delete on bmx_record_uploads to service_role;

-- Book room for one upload to the artist's own draft. Returns { ok } or { error }.
-- One lock for the whole shop, so parallel requests can't pass the disk limits together.
create or replace function bmx_upload_slot(
  p_id uuid, p_release uuid, p_artist text, p_track int, p_path text, p_bytes bigint,
  p_max_artist bigint, p_max_unreviewed bigint, p_max_total bigint
) returns jsonb language plpgsql set search_path = public as $$
declare
  v_tracks int;
  v_artist bigint;
  v_unreviewed bigint;
  v_total bigint;
begin
  perform pg_advisory_xact_lock(20261222, 0);
  select coalesce(jsonb_array_length(tracks), 1) into v_tracks from bmx_records
  where id = p_release and artist_identity_key = p_artist and status = 'draft' for update;
  if not found then return jsonb_build_object('error', 'no_draft'); end if;
  if p_track < 1 or p_track > v_tracks then return jsonb_build_object('error', 'no_track'); end if;

  select coalesce(sum(u.bytes), 0),
         coalesce(sum(u.bytes) filter (where w.unreviewed), 0),
         coalesce(sum(u.bytes) filter (where w.unreviewed and u.artist_identity_key = p_artist), 0)
  into v_total, v_unreviewed, v_artist
  from bmx_record_uploads u left join bmx_records r on r.id = u.release_id
  cross join lateral (select u.state <> 'used' or r.id is null or r.status in ('draft', 'review') as unreviewed) w;
  if v_artist + p_bytes > p_max_artist then return jsonb_build_object('error', 'artist_full'); end if;
  if v_unreviewed + p_bytes > p_max_unreviewed or v_total + p_bytes > p_max_total then return jsonb_build_object('error', 'shop_full'); end if;

  insert into bmx_record_uploads (id, release_id, track_no, artist_identity_key, path, bytes)
  values (p_id, p_release, p_track, p_artist, p_path, p_bytes);
  update bmx_records set updated_at = now() where id = p_release;
  return jsonb_build_object('ok', true);
end $$;

-- Put a checked upload on its track. False if the release has left draft or the upload isn't open any more.
create or replace function bmx_set_audio(
  p_id uuid, p_release uuid, p_artist text, p_track int, p_bytes bigint, p_seconds int, p_preview int[]
) returns boolean language plpgsql set search_path = public as $$
declare v_path text;
begin
  perform 1 from bmx_records where id = p_release and artist_identity_key = p_artist and status = 'draft' for update;
  if not found then return false; end if;
  update bmx_record_uploads set state = 'used', bytes = p_bytes
  where id = p_id and release_id = p_release and artist_identity_key = p_artist and track_no = p_track and state = 'open'
  returning path into v_path;
  if not found then return false; end if;
  update bmx_record_uploads set state = 'dead' where release_id = p_release and track_no = p_track and state = 'used' and id <> p_id;
  update bmx_records set
    audio_refs = coalesce(audio_refs, '{}'::jsonb) || jsonb_build_object(p_track::text,
      jsonb_build_object('path', v_path, 'bytes', p_bytes, 'seconds', p_seconds, 'preview', to_jsonb(p_preview))),
    tracks = case when tracks is null then null else jsonb_set(tracks, array[(p_track - 1)::text, 'seconds'], to_jsonb(p_seconds)) end
  where id = p_release;
  return true;
end $$;

-- Delete drafts nobody has touched for p_draft_secs and list stored files to delete. Nothing younger than p_link_secs
-- is listed: its upload link could still work, and would put the file back.
create or replace function bmx_upload_sweep(p_draft_secs int, p_link_secs int)
returns text[] language plpgsql set search_path = public as $$
begin
  delete from bmx_records where status = 'draft' and updated_at < now() - make_interval(secs => p_draft_secs);
  update bmx_record_uploads set state = 'dead'
  where created_at < now() - make_interval(secs => p_link_secs) and (state = 'open' or (state = 'used' and release_id is null));
  return array(select path from bmx_record_uploads
    where state = 'dead' and created_at < now() - make_interval(secs => p_link_secs) order by created_at limit 100);
end $$;

-- Forget files the storage server has deleted.
create or replace function bmx_uploads_gone(p_paths text[])
returns void language sql set search_path = public as $$
  delete from bmx_record_uploads where state = 'dead' and path = any (p_paths)
$$;

revoke all on function bmx_audio_complete(jsonb, jsonb) from public, anon, authenticated;
revoke all on function bmx_records_guard() from public, anon, authenticated;
revoke all on function bmx_upload_slot(uuid, uuid, text, int, text, bigint, bigint, bigint, bigint) from public, anon, authenticated;
revoke all on function bmx_set_audio(uuid, uuid, text, int, bigint, int, int[]) from public, anon, authenticated;
revoke all on function bmx_upload_sweep(int, int) from public, anon, authenticated;
revoke all on function bmx_uploads_gone(text[]) from public, anon, authenticated;
grant execute on function bmx_audio_complete(jsonb, jsonb) to service_role;
grant execute on function bmx_upload_slot(uuid, uuid, text, int, text, bigint, bigint, bigint, bigint) to service_role;
grant execute on function bmx_set_audio(uuid, uuid, text, int, bigint, int, int[]) to service_role;
grant execute on function bmx_upload_sweep(int, int) to service_role;
grant execute on function bmx_uploads_gone(text[]) to service_role;

-- The private bucket: MP3 only, 20 MB a file. Files are reached through short-lived signed links from the server.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('bmusic-records', 'bmusic-records', false, 20971520, array['audio/mpeg'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- Holds even if another app adds a policy that opens every bucket. Other buckets are not affected.
alter table storage.objects enable row level security;
drop policy if exists "bmusic-records is server only" on storage.objects;
create policy "bmusic-records is server only" on storage.objects as restrictive for all to anon, authenticated
  using (bucket_id <> 'bmusic-records') with check (bucket_id <> 'bmusic-records');
