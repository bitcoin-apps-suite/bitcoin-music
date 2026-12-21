import { NextResponse } from 'next/server'
import { query } from '@/lib/bmusic/db'
import { getRecord, trackList } from '@/lib/bmusic/record-audio'
import { fail, ipHash, shopRoute, tooMany, within } from '@/lib/bmusic/record-shop'
import { isUuid } from '@/lib/bmusic/records'

export const dynamic = 'force-dynamic'

/** One record, on sale or closed, with the length of each track. Anything else is a 404: drafts and removals aren't public. */
export const GET = shopRoute(async (request, { params }: { params: Promise<{ releaseId: string }> }) => {
  const { releaseId } = await params
  if (!isUuid(releaseId)) return fail(404, 'no such record')
  if (!(await within(`record:ip:${ipHash(request)}`, 120))) return tooMany()
  const r = await getRecord(releaseId)
  if (r?.status !== 'on_sale' && r?.status !== 'closed') return fail(404, 'no such record')
  const [stock] = r.status === 'on_sale' ? await query<{ copies_left: number }>(`bmx_records_public?id=eq.${releaseId}&select=copies_left`) : []
  return NextResponse.json({
    id: r.id, status: r.status, kind: r.kind, title: r.title, artist: r.artist_name, cover: r.cover_url, tracks: trackList(r),
    runSize: r.run_size, copiesLeft: stock?.copies_left ?? 0, priceUsdCents: r.price_cents,
  }, { headers: { 'cache-control': 'public, s-maxage=15' } })
})

export { OPTIONS } from '@/lib/bmusic/record-shop'
