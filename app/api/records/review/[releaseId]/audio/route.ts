import { NextResponse } from 'next/server'
import { verifyWalletSig } from '@/lib/bmusic/listeners'
import { audioRef, getRecord, isReviewer, REVIEWER_AUTH_PROTOCOL, trackLink, trackNo } from '@/lib/bmusic/record-audio'
import { fail, ipHash, readSigned, shopRoute, tooMany, within } from '@/lib/bmusic/record-shop'
import { isUuid } from '@/lib/bmusic/records'

export const dynamic = 'force-dynamic'

/**
 * A short-lived link for a reviewer to hear a submitted track in full. Body: { identityKey, ts, sig, n };
 * sig = createSignature({ protocolID: REVIEWER_AUTH_PROTOCOL, keyID: String(ts), counterparty: 'anyone',
 * data: utf8("record-review-audio:<releaseId>:<n>:<ts>") }).
 */
export const POST = shopRoute(async (request, { params }: { params: Promise<{ releaseId: string }> }) => {
  const { releaseId } = await params
  const b = await readSigned(request)
  const n = typeof b?.n === 'number' ? trackNo(b.n) : null
  if (!isUuid(releaseId) || !b || !n) return fail(400, 'identityKey, ts, sig and n (the track number) are required')
  const { identityKey, ts, sig } = b
  if (!(await within(`review-audio:ip:${ipHash(request)}`, 200))) return tooMany()
  if (!(await verifyWalletSig(identityKey, REVIEWER_AUTH_PROTOCOL, String(ts), `record-review-audio:${releaseId}:${n}:${ts}`, sig, ts))) return fail(401, 'bad signature')
  if (!isReviewer(identityKey)) return fail(403, 'this wallet isn’t a reviewer')

  const release = await getRecord(releaseId)
  const ref = release && release.status !== 'draft' ? audioRef(release, n) : null
  if (!ref) return fail(404, 'no such track')
  return NextResponse.json({ releaseId, revision: release!.revision, n, ...(await trackLink(ref)) }, { headers: { 'cache-control': 'no-store' } })
})

export { OPTIONS } from '@/lib/bmusic/record-shop'
