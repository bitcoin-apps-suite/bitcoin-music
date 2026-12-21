import { NextResponse } from 'next/server'
import { query } from '@/lib/bmusic/db'
import { ARTIST_AUTH_PROTOCOL, verifyWalletSig } from '@/lib/bmusic/listeners'
import { trackList, type RecordRow } from '@/lib/bmusic/record-audio'
import { fail, ipHash, readSigned, shopRoute, tooMany, within } from '@/lib/bmusic/record-shop'

export const dynamic = 'force-dynamic'

/**
 * The artist's own releases, with a reviewer's reason if one was sent back. Body: { identityKey, ts, sig };
 * sig = createSignature({ protocolID: ARTIST_AUTH_PROTOCOL, keyID: String(ts), counterparty: 'anyone', data: utf8("record-mine:<ts>") }).
 */
export const POST = shopRoute(async (request) => {
  const b = await readSigned(request)
  if (!b) return fail(400, 'identityKey, ts and sig are required')
  const { identityKey, ts, sig } = b
  if (!(await within(`mine:ip:${ipHash(request)}`, 60))) return tooMany()
  if (!(await verifyWalletSig(identityKey, ARTIST_AUTH_PROTOCOL, String(ts), `record-mine:${ts}`, sig, ts))) return fail(401, 'bad signature')

  const rows = await query<RecordRow>(
    `bmx_records?artist_identity_key=eq.${identityKey}&select=id,kind,title,status,tracks,audio_refs,run_size,price_cents,review_note,submitted_at,created_at&order=created_at.desc&limit=100`,
  )
  return NextResponse.json({
    releases: rows.map((r) => ({
      id: r.id, kind: r.kind, title: r.title, status: r.status, runSize: r.run_size, priceUsdCents: r.price_cents, note: r.review_note,
      tracks: trackList(r).map((t) => ({ ...t, uploaded: t.seconds !== null })), submittedAt: r.submitted_at, createdAt: r.created_at,
    })),
  }, { headers: { 'cache-control': 'no-store' } })
})

export { OPTIONS } from '@/lib/bmusic/record-shop'
