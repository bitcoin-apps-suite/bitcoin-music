import { NextResponse } from 'next/server'
import { query } from '@/lib/bmusic/db'
import { verifyWalletSig } from '@/lib/bmusic/listeners'
import { isReviewer, REVIEWER_AUTH_PROTOCOL, trackList, type RecordRow } from '@/lib/bmusic/record-audio'
import { fail, ipHash, readSigned, shopRoute, tooMany, within } from '@/lib/bmusic/record-shop'

export const dynamic = 'force-dynamic'

/**
 * Releases for a reviewer, longest waiting first. Body: { identityKey, ts, sig, status } where status is 'review'
 * (waiting), 'on_sale', 'closed' or 'removed'; sig = createSignature({ protocolID: REVIEWER_AUTH_PROTOCOL,
 * keyID: String(ts), counterparty: 'anyone', data: utf8("record-review-list:<status>:<ts>") }).
 */
export const POST = shopRoute(async (request) => {
  const b = await readSigned(request)
  if (!b || typeof b.status !== 'string' || !['review', 'on_sale', 'closed', 'removed'].includes(b.status)) return fail(400, 'identityKey, ts, sig and status are required')
  const { identityKey, ts, sig, status } = b
  if (!(await within(`review:ip:${ipHash(request)}`, 120))) return tooMany()
  if (!(await verifyWalletSig(identityKey, REVIEWER_AUTH_PROTOCOL, String(ts), `record-review-list:${status}:${ts}`, sig, ts))) return fail(401, 'bad signature')
  if (!isReviewer(identityKey)) return fail(403, 'this wallet isn’t a reviewer')

  const rows = await query<RecordRow>(
    `bmx_records?status=eq.${status}&select=id,kind,title,artist_name,artist_identity_key,cover_url,tracks,audio_refs,run_size,price_cents,revision,submitted_at,review_note&order=submitted_at.asc&limit=200`,
  )
  return NextResponse.json({
    releases: rows.map((r) => ({
      id: r.id, revision: r.revision, kind: r.kind, title: r.title, artist: r.artist_name, artistIdentityKey: r.artist_identity_key, cover: r.cover_url,
      tracks: trackList(r), runSize: r.run_size, priceUsdCents: r.price_cents, submittedAt: r.submitted_at, note: r.review_note,
    })),
  }, { headers: { 'cache-control': 'no-store' } })
})

export { OPTIONS } from '@/lib/bmusic/record-shop'
