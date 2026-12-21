import { randomUUID } from 'node:crypto'
import { NextResponse } from 'next/server'
import { rpc } from '@/lib/bmusic/db'
import { ARTIST_AUTH_PROTOCOL, verifyWalletSig } from '@/lib/bmusic/listeners'
import { MAX_ARTIST_BYTES, MAX_AUDIO_BYTES, MAX_TOTAL_BYTES, MAX_UNREVIEWED_BYTES, sweepUploads, trackNo, UPLOAD_SECS } from '@/lib/bmusic/record-audio'
import { fail, ipHash, readSigned, shopRoute, tooMany, within } from '@/lib/bmusic/record-shop'
import { isUuid } from '@/lib/bmusic/records'
import { uploadLink } from '@/lib/bmusic/storage'

export const dynamic = 'force-dynamic'

const REFUSED: Record<string, [number, string]> = {
  no_draft: [404, 'you have no draft with that id'],
  no_track: [404, 'this release has no track with that number'],
  artist_full: [409, 'you have too much audio waiting; publish a release, or wait a few hours for unused uploads to clear'],
  shop_full: [503, 'the shop can’t take more audio right now; try again later'],
}

/**
 * An upload link for one track of the artist's own draft. Body: { identityKey, ts, sig, n } (n = track number; 1 for a
 * single); sig = createSignature({ protocolID: ARTIST_AUTH_PROTOCOL, keyID: String(ts), counterparty: 'anyone',
 * data: utf8("record-audio-upload:<releaseId>:<n>:<ts>") }). PUT the MP3 to `url` with `headers`, then POST …/confirm.
 */
export const POST = shopRoute(async (request, { params }: { params: Promise<{ releaseId: string }> }) => {
  const { releaseId } = await params
  const b = await readSigned(request)
  const n = typeof b?.n === 'number' ? trackNo(b.n) : null
  if (!isUuid(releaseId) || !b || !n) return fail(400, 'identityKey, ts, sig and n (the track number) are required')
  const { identityKey, ts, sig } = b
  if (!(await within(`upload:ip:${ipHash(request)}`, 60, 86_400))) return tooMany()
  if (!(await verifyWalletSig(identityKey, ARTIST_AUTH_PROTOCOL, String(ts), `record-audio-upload:${releaseId}:${n}:${ts}`, sig, ts))) return fail(401, 'bad signature')
  if (!(await within(`upload:key:${identityKey}`, 60, 86_400))) return tooMany()

  await sweepUploads()
  const uploadId = randomUUID()
  const path = `${releaseId}/${n}/${uploadId}.mp3`
  const slot = await rpc<{ ok: true } | { error: string }>('bmx_upload_slot', {
    p_id: uploadId, p_release: releaseId, p_artist: identityKey, p_track: n, p_path: path, p_bytes: MAX_AUDIO_BYTES,
    p_max_artist: MAX_ARTIST_BYTES, p_max_unreviewed: MAX_UNREVIEWED_BYTES, p_max_total: MAX_TOTAL_BYTES,
  })
  if ('error' in slot) return fail(...(REFUSED[slot.error] ?? [409, 'this track can’t take an upload right now']))

  const { url, expiresAt } = await uploadLink(path)
  // the cleanup relies on every link having run out before its file is deleted
  if (expiresAt > Date.now() + UPLOAD_SECS * 1000) throw new Error('upload links last too long: lower the storage server’s signed upload expiry')
  return NextResponse.json({
    uploadId, n, url, method: 'PUT', headers: { 'content-type': 'audio/mpeg' }, maxBytes: MAX_AUDIO_BYTES, expiresAt: new Date(expiresAt).toISOString(),
  }, { status: 201 })
})

export { OPTIONS } from '@/lib/bmusic/record-shop'
