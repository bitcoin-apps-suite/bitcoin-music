import { NextResponse } from 'next/server'
import { query } from '@/lib/bmusic/db'
import { shopRoute } from '@/lib/bmusic/record-shop'
import type { RecordTrack } from '@/lib/bmusic/records'

export const dynamic = 'force-dynamic'

type Row = {
  id: string; kind: 'track' | 'album'; title: string; artist_name: string; cover_url: string
  tracks: RecordTrack[] | null; run_size: number; copies_left: number; price_cents: number
}

/** The public catalogue: releases on sale, newest first (the latest 100). */
export const GET = shopRoute(async () => {
  const rows = await query<Row>('bmx_records_public?select=id,kind,title,artist_name,cover_url,tracks,run_size,copies_left,price_cents&order=created_at.desc&limit=100')
  return NextResponse.json({
    records: rows.map((r) => ({
      id: r.id, kind: r.kind, title: r.title, artist: r.artist_name, cover: r.cover_url, tracks: r.tracks,
      runSize: r.run_size, copiesLeft: r.copies_left, priceUsdCents: r.price_cents,
    })),
  }, { headers: { 'cache-control': 'public, s-maxage=15' } })
})

export { OPTIONS } from '@/lib/bmusic/record-shop'
