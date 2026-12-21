import { NextResponse } from 'next/server'
import { query } from '@/lib/bmusic/db'
import { audioRef, getRecord, ownersCanPlay, trackLink, trackNo } from '@/lib/bmusic/record-audio'
import { HolderUnknown, holderOf, keyHash, NoHolder, playMessage, signedBy } from '@/lib/bmusic/record-holder'
import { fail, ipHash, readJson, shopRoute, tooMany, within, type CopyRow } from '@/lib/bmusic/record-shop'
import { isIdentityKey, isUuid, MAX_RUN } from '@/lib/bmusic/records'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * A short-lived link to a full track, for whoever holds the copy now. Body: { copy, n, publicKey, ts, sig }.
 * Signed with the key the copy is locked to, not the identity key: from the wallet's customInstructions for the copy,
 * publicKey = getPublicKey({ protocolID, keyID, counterparty, forSelf: true }) and sig (DER hex) = createSignature({
 * protocolID, keyID, counterparty, data: utf8("bMusicX record-play:<releaseId>:<copy>:<n>:<ts>") }).
 */
export const POST = shopRoute(async (request, { params }: { params: Promise<{ releaseId: string }> }) => {
  const { releaseId } = await params
  const b = await readJson(request, 4096)
  const n = typeof b?.n === 'number' ? trackNo(b.n) : null
  if (!isUuid(releaseId) || !b || !n || !Number.isInteger(b.copy) || (b.copy as number) < 1 || (b.copy as number) > MAX_RUN || !isIdentityKey(b.publicKey) || typeof b.ts !== 'number' || typeof b.sig !== 'string')
    return fail(400, 'copy, n, publicKey, ts and sig are required')
  const { publicKey, ts, sig } = b
  const copy = b.copy as number
  if (!(await within(`play:ip:${ipHash(request)}`, 120))) return tooMany()
  if (Math.abs(Date.now() - ts) > 5 * 60_000 || !signedBy(publicKey, playMessage(releaseId, copy, n, ts), sig)) return fail(401, 'bad signature')

  const release = await getRecord(releaseId)
  const ref = release && ownersCanPlay(release.status) ? audioRef(release, n) : null
  if (!ref) return fail(404, 'this track can’t be played')
  const [sold] = await query<Pick<CopyRow, 'outpoint'>>(`bmx_record_copies?release_id=eq.${releaseId}&copy_no=eq.${copy}&status=in.(paid,delivered)&select=outpoint`)
  if (!sold?.outpoint) return fail(404, 'that copy hasn’t been sold')

  let holder: string
  try {
    holder = await holderOf(sold.outpoint)
  } catch (e) {
    if (e instanceof NoHolder) return fail(409, 'this copy can’t be played: ' + e.message)
    if (!(e instanceof HolderUnknown)) throw e
    console.error('record shop: holder unknown', sold.outpoint, e.message)
    return fail(503, 'we can’t check who holds this copy right now, so it can’t be played; try again in a few minutes')
  }
  if (holder !== keyHash(publicKey)) return fail(403, `copy ${copy} of ${release!.run_size} is held by a different key now`)
  if (!(await within(`play:copy:${releaseId}:${copy}`, 200))) return tooMany()
  return NextResponse.json({ releaseId, copy, n, ...(await trackLink(ref)) }, { headers: { 'cache-control': 'no-store' } })
})

export { OPTIONS } from '@/lib/bmusic/record-shop'
