import { NextResponse } from 'next/server'
import { updateWhere } from '@/lib/bmusic/db'
import { verifyWalletSig } from '@/lib/bmusic/listeners'
import { afterReview, getRecord, isReviewAction, isReviewer, REVIEWER_AUTH_PROTOCOL } from '@/lib/bmusic/record-audio'
import { fail, ipHash, readSigned, shopRoute, tooMany, within } from '@/lib/bmusic/record-shop'
import { cleanText, isUuid } from '@/lib/bmusic/records'

export const dynamic = 'force-dynamic'

/**
 * A reviewer's decision. Body: { identityKey, ts, sig, action, revision, reason? }. action: 'approve' (on sale),
 * 'reject' (back to draft), 'close' (no more sales; owners keep playing) or 'remove' (no sales and no playback).
 * `revision` is the one from the review list, so nobody can approve a version they haven't heard. reject and remove
 * need a reason, which the artist sees. sig = createSignature({ protocolID: REVIEWER_AUTH_PROTOCOL, keyID: String(ts),
 * counterparty: 'anyone', data: utf8("record-review:<releaseId>:<revision>:<action>:<ts>:<reason, or nothing>") }).
 */
export const POST = shopRoute(async (request, { params }: { params: Promise<{ releaseId: string }> }) => {
  const { releaseId } = await params
  const b = await readSigned(request)
  if (!isUuid(releaseId) || !b || !isReviewAction(b.action) || !Number.isSafeInteger(b.revision) || (b.reason !== undefined && typeof b.reason !== 'string'))
    return fail(400, 'identityKey, ts, sig, action and revision are required')
  const { identityKey, ts, sig, action, revision } = b
  const reason = (b.reason as string | undefined) ?? ''
  if (!(await within(`review:ip:${ipHash(request)}`, 120))) return tooMany()
  if (!(await verifyWalletSig(identityKey, REVIEWER_AUTH_PROTOCOL, String(ts), `record-review:${releaseId}:${revision}:${action}:${ts}:${reason}`, sig, ts))) return fail(401, 'bad signature')
  if (!isReviewer(identityKey)) return fail(403, 'this wallet isn’t a reviewer')

  const note = reason ? cleanText(reason, 300) : null
  if (reason ? !note : action === 'reject' || action === 'remove') return fail(400, 'give a reason, up to 300 characters on one line')

  const release = await getRecord(releaseId)
  if (!release || release.status === 'draft') return fail(404, 'no such release')
  const to = afterReview(action, release.status)
  if (!to || release.revision !== revision) return fail(409, `this release has changed: it is now ${release.status}, revision ${release.revision}`)
  const done = await updateWhere('bmx_records', { id: releaseId, status: release.status, revision: String(revision) },
    { status: to, review_note: note, reviewed_by: identityKey, reviewed_at: new Date().toISOString() })
  return done.length ? NextResponse.json({ releaseId, status: to }) : fail(409, 'another reviewer got there first; load the list again')
})

export { OPTIONS } from '@/lib/bmusic/record-shop'
