import { NextResponse } from 'next/server'
import { getOne, rpc, updateWhere } from '@/lib/bmusic/db'
import { ARTIST_AUTH_PROTOCOL, verifyWalletSig } from '@/lib/bmusic/listeners'
import { readMp3 } from '@/lib/bmusic/mp3'
import { trackNo } from '@/lib/bmusic/record-audio'
import { fail, ipHash, readSigned, shopRoute, tooMany, within } from '@/lib/bmusic/record-shop'
import { isUuid } from '@/lib/bmusic/records'
import { readAudio } from '@/lib/bmusic/storage'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * Check an uploaded file and put it on its track. Body: { identityKey, ts, sig, n, uploadId }; sig = createSignature({
 * protocolID: ARTIST_AUTH_PROTOCOL, keyID: String(ts), counterparty: 'anyone',
 * data: utf8("record-audio-confirm:<releaseId>:<n>:<uploadId>:<ts>") }). A new file for a track replaces the old one, while it is a draft.
 */
export const POST = shopRoute(async (request, { params }: { params: Promise<{ releaseId: string }> }) => {
  const { releaseId } = await params
  const b = await readSigned(request)
  const n = typeof b?.n === 'number' ? trackNo(b.n) : null
  if (!isUuid(releaseId) || !b || !n || !isUuid(b.uploadId)) return fail(400, 'identityKey, ts, sig, n and uploadId are required')
  const { identityKey, ts, sig, uploadId } = b
  if (!(await within(`confirm:ip:${ipHash(request)}`, 60))) return tooMany()
  if (!(await verifyWalletSig(identityKey, ARTIST_AUTH_PROTOCOL, String(ts), `record-audio-confirm:${releaseId}:${n}:${uploadId}:${ts}`, sig, ts))) return fail(401, 'bad signature')
  if (!(await within(`confirm:key:${identityKey}`, 120, 86_400))) return tooMany()

  const up = await getOne<{ release_id: string | null; artist_identity_key: string; track_no: number; path: string; state: string }>('bmx_record_uploads', 'id', uploadId)
  if (!up || up.release_id !== releaseId || up.artist_identity_key !== identityKey || up.track_no !== n || up.state !== 'open')
    return fail(404, 'this upload isn’t open; ask for a new one')
  const file = await readAudio(up.path)
  if (!file?.length) return fail(409, 'the file hasn’t arrived yet; upload it, then confirm')

  const mp3 = readMp3(file)
  if ('error' in mp3) {
    await updateWhere('bmx_record_uploads', { id: uploadId, state: 'open' }, { state: 'dead' })
    return fail(422, mp3.error)
  }
  const saved = await rpc<boolean>('bmx_set_audio', {
    p_id: uploadId, p_release: releaseId, p_artist: identityKey, p_track: n, p_bytes: file.length, p_seconds: mp3.seconds, p_preview: mp3.preview,
  })
  return saved ? NextResponse.json({ releaseId, n, bytes: file.length, seconds: mp3.seconds }) : fail(409, 'this release is no longer a draft, or the upload was already used')
})

export { OPTIONS } from '@/lib/bmusic/record-shop'
