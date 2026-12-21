-- bMusicX record shop, phase 1 (docs/RECORD-SHOP.md). Applied to production 21 Dec 2026.
-- Albums and tracks sold as limited runs: each buyer gets "copy N of M". The copy itself is a small 1Sat
-- record in the buyer's own wallet; these tables hold the catalogue, the copy numbers and the stored quotes.
-- Service-role only (RLS on, no policies), like the other bmusic_* tables. The public reads the view.

create table if not exists bmx_records (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('track', 'album')),
  title text not null check (char_length(title) between 1 and 120),
  artist_name text not null check (char_length(artist_name) between 1 and 80),
  artist_identity_key text not null check (artist_identity_key ~ '^0[23][0-9a-f]{64}$'),
  artist_payout_script text check (artist_payout_script ~ '^76a914[0-9a-f]{40}88ac$'), -- null = BRC-29 to the identity key
  cover_url text not null check (cover_url like 'https://%' and char_length(cover_url) <= 500),
  audio_refs jsonb,                          -- PRIVATE: where the full audio is kept. Never in the public view.
  tracks jsonb,                              -- albums: [{ n, title, seconds? }]
  run_size int not null check (run_size between 1 and 10000),  -- fixed once created: it is inscribed in every copy
  price_cents int not null check (price_cents between 1 and 100000),
  owns_rights boolean not null check (owns_rights),
  suno_terms_ok boolean not null check (suno_terms_ok),
  status text not null default 'draft' check (status in ('draft', 'on_sale', 'closed')),
  created_at timestamptz not null default now(),
  check ((kind = 'album') = (tracks is not null))
);
create index if not exists bmx_records_status on bmx_records (status, created_at desc);
create index if not exists bmx_records_artist on bmx_records (artist_identity_key);

-- One row per copy number that has been handed out. A lapsed reservation's row is reused for the next buyer.
create table if not exists bmx_record_copies (
  release_id uuid not null references bmx_records (id),
  copy_no int not null check (copy_no >= 1),
  quote_id text not null unique,
  buyer_identity_key text not null,
  ip_hash text not null,
  status text not null default 'reserved' check (status in ('reserved', 'settling', 'paid', 'delivered', 'expired')),
  reserved_until timestamptz not null,
  outputs jsonb,                             -- the quoted payments, checked at settle
  derivation jsonb,                          -- BRC-29 details of the shop's share
  inscription text,                          -- the exact JSON the copy must carry
  sats_total bigint,
  txid text unique,                          -- one transaction settles one copy
  outpoint text unique,
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (release_id, copy_no)
);
create index if not exists bmx_record_copies_buyer on bmx_record_copies (buyer_identity_key, status);
create index if not exists bmx_record_copies_ip on bmx_record_copies (ip_hash) where status in ('reserved', 'settling');

-- Request counters for rate limits: one row per bucket (a hashed address or an identity key) per time window.
create table if not exists bmx_rate_hits (
  bucket text not null,
  window_start timestamptz not null,
  hits int not null default 1,
  primary key (bucket, window_start)
);
create index if not exists bmx_rate_hits_window on bmx_rate_hits (window_start);

alter table bmx_records enable row level security;
alter table bmx_record_copies enable row level security;
alter table bmx_rate_hits enable row level security;
revoke all on bmx_records, bmx_record_copies, bmx_rate_hits from anon, authenticated;
grant select, insert, update, delete on bmx_records, bmx_record_copies, bmx_rate_hits to service_role;

-- Count one request; true while the bucket is within p_max for the current window.
create or replace function bmx_rate_hit(p_bucket text, p_max int, p_secs int)
returns boolean language plpgsql set search_path = public as $$
declare v_hits int;
begin
  insert into bmx_rate_hits as h (bucket, window_start)
  values (p_bucket, to_timestamp(floor(extract(epoch from now()) / p_secs) * p_secs))
  on conflict (bucket, window_start) do update set hits = h.hits + 1
  returning h.hits into v_hits;
  if random() < 0.01 then
    delete from bmx_rate_hits where window_start < now() - interval '2 days';
  end if;
  return v_hits <= p_max;
end $$;

-- Reserve the next free copy number. Returns { copy_no, reserved_until } or { error }.
-- The release row is locked, so two buyers never get the same number and copy_no never passes run_size.
-- The advisory locks make the per-buyer and per-address limits hold across releases too (always taken in the
-- same order: buyer, address, release).
create or replace function bmx_reserve_copy(
  p_release uuid, p_quote text, p_buyer text, p_ip text, p_max_buyer int, p_max_ip int, p_secs int
) returns jsonb language plpgsql set search_path = public as $$
declare
  v_run int;
  v_no int;
  v_until timestamptz;
begin
  perform pg_advisory_xact_lock(20261220, hashtext('buyer:' || p_buyer));
  perform pg_advisory_xact_lock(20261221, hashtext('ip:' || p_ip));
  select run_size into v_run from bmx_records where id = p_release and status = 'on_sale' for update;
  if not found then return jsonb_build_object('error', 'not_on_sale'); end if;

  if (select count(*) from bmx_record_copies where buyer_identity_key = p_buyer
        and (status = 'settling' or (status = 'reserved' and reserved_until > clock_timestamp()))) >= p_max_buyer
  or (select count(*) from bmx_record_copies where ip_hash = p_ip
        and (status = 'settling' or (status = 'reserved' and reserved_until > clock_timestamp()))) >= p_max_ip
  then return jsonb_build_object('error', 'too_many_held'); end if;

  v_until := clock_timestamp() + make_interval(secs => p_secs);

  -- a lapsed reservation first (the row lock re-checks it, in case its buyer is settling right now)
  select copy_no into v_no from bmx_record_copies
  where release_id = p_release and copy_no <= v_run
    and (status = 'expired' or (status = 'reserved' and reserved_until <= clock_timestamp()))
  order by copy_no limit 1 for update;
  if found then
    update bmx_record_copies set quote_id = p_quote, buyer_identity_key = p_buyer, ip_hash = p_ip, status = 'reserved',
      reserved_until = v_until, outputs = null, derivation = null, inscription = null, sats_total = null,
      txid = null, outpoint = null, paid_at = null, created_at = now()
    where release_id = p_release and copy_no = v_no;
  else
    select coalesce(max(copy_no), 0) + 1 into v_no from bmx_record_copies where release_id = p_release;
    if v_no > v_run then return jsonb_build_object('error', 'sold_out'); end if;
    insert into bmx_record_copies (release_id, copy_no, quote_id, buyer_identity_key, ip_hash, reserved_until)
    values (p_release, v_no, p_quote, p_buyer, p_ip, v_until);
  end if;
  return jsonb_build_object('copy_no', v_no, 'reserved_until', v_until);
end $$;

-- Supabase lets everyone execute new functions by default; these two are for the server only.
revoke all on function bmx_rate_hit(text, int, int) from public, anon, authenticated;
revoke all on function bmx_reserve_copy(uuid, text, text, text, int, int, int) from public, anon, authenticated;
grant execute on function bmx_rate_hit(text, int, int) to service_role;
grant execute on function bmx_reserve_copy(uuid, text, text, text, int, int, int) to service_role;

-- The public catalogue: no artist or buyer keys, no payout scripts, no audio refs.
create or replace view bmx_records_public as
select r.id, r.kind, r.title, r.artist_name, r.cover_url, r.tracks, r.run_size, r.price_cents, r.created_at,
  r.run_size - (select count(*)::int from bmx_record_copies c where c.release_id = r.id
    and (c.status in ('settling', 'paid', 'delivered') or (c.status = 'reserved' and c.reserved_until > now()))) as copies_left
from bmx_records r
where r.status = 'on_sale';
-- A simple view is writable and runs as its owner, so drop the default write grants before giving read.
revoke all on bmx_records_public from public, anon, authenticated;
grant select on bmx_records_public to anon, authenticated, service_role;
