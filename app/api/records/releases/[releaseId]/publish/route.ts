import { NextResponse } from 'next/server'
import { updateWhere } from '@/lib/bmusic/db'
import { ARTIST_AUTH_PROTOCOL, verifyWalletSig } from '@/lib/bmusic/listeners'
import { getRecord, missingAudio } from '@/lib/bmusic/record-audio'
import { fail, ipHash, readSigned, shopRoute, tooMany, within } from '@/lib/bmusic/record-shop'
import { isUuid } from '@/lib/bmusic/records'

export const dynamic = 'force-dynamic'

/**
 * The artist sends their own finished draft to be checked; a reviewer then puts it on sale. Body: { identityKey, ts, sig };
 * sig = createSignature({ protocolID: ARTIST_AUTH_PROTOCOL, keyID: String(ts), counterparty: 'anyone',
 * data: utf8("record-publish:<releaseId>:<ts>") }).
 */
export const POST = shopRoute(async (request, { params }: { params: Promise<{ releaseId: string }> }) => {
  const { releaseId } = await params
  const b = await readSigned(request)
  if (!isUuid(releaseId) || !b) return fail(400, 'identityKey, ts and sig are required')
  const { identityKey, ts, sig } = b
  if (!(await within(`release:ip:${ipHash(request)}`, 30))) return tooMany()
  if (!(await verifyWalletSig(identityKey, ARTIST_AUTH_PROTOCOL, String(ts), `record-publish:${releaseId}:${ts}`, sig, ts))) return fail(401, 'bad signature')

  const release = await getRecord(releaseId)
  if (!release || release.artist_identity_key !== identityKey || release.status !== 'draft') return fail(404, 'you have no draft with that id')
  const missing = missingAudio(release)
  if (missing.length) return fail(409, `upload the audio first; missing: track ${missing.join(', ')}`)
  const done = await updateWhere('bmx_records', { id: releaseId, artist_identity_key: identityKey, status: 'draft' }, { status: 'review' })
  return done.length ? NextResponse.json({ releaseId, status: 'review' }) : fail(409, 'this draft has just changed; try again')
})

export { OPTIONS } from '@/lib/bmusic/record-shop'
