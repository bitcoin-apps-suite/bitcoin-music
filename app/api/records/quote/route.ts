import { randomBytes } from 'node:crypto'
import { NextResponse } from 'next/server'
import { getOne, rpc, updateWhere } from '@/lib/bmusic/db'
import { verifyWalletSig } from '@/lib/bmusic/listeners'
import { BUYER_AUTH_PROTOCOL, fail, ipHash, MAX_HELD_PER_BUYER, MAX_HELD_PER_IP, readJson, shopRoute, tooMany, within } from '@/lib/bmusic/record-shop'
import { copyInscription, copyOutput, isIdentityKey, isUuid, saleOutputs, type RecordRelease } from '@/lib/bmusic/records'
import { centsToSats, QUOTE_TTL_MS, usdPerBsv } from '@/lib/bmusic/server'

export const dynamic = 'force-dynamic'

/**
 * Reserve the next copy of a release for 10 minutes and quote it.
 * Body: { releaseId, identityKey, ts, sig }; sig = buyer wallet createSignature({ protocolID: BUYER_AUTH_PROTOCOL,
 * keyID: String(ts), counterparty: 'anyone', data: utf8("record-quote:<releaseId>:<ts>") }). Signed so that nobody can
 * use up another buyer's limits. Put `outputs` and `copyOutput` in one createAction with noSend, then POST …/settle.
 */
export const POST = shopRoute(async (request) => {
  const b = await readJson(request, 4096)
  if (!b || !isUuid(b.releaseId) || !isIdentityKey(b.identityKey) || typeof b.ts !== 'number' || typeof b.sig !== 'string')
    return fail(400, 'releaseId, identityKey, ts and sig are required')
  const { releaseId, identityKey, ts, sig } = b

  const ip = ipHash(request)
  if (!(await within(`quote:ip:${ip}`, 60))) return tooMany()
  if (!(await verifyWalletSig(identityKey, BUYER_AUTH_PROTOCOL, String(ts), `record-quote:${releaseId}:${ts}`, sig, ts))) return fail(401, 'bad signature')
  if (!(await within(`quote:key:${identityKey}`, 10))) return tooMany()

  const release = await getOne<RecordRelease & { status: string }>('bmx_records', 'id', releaseId)
  if (!release || release.status !== 'on_sale') return fail(404, 'this record isn’t on sale')
  const priceSats = centsToSats(release.price_cents, await usdPerBsv())

  const quoteId = randomBytes(16).toString('hex')
  const held = await rpc<{ copy_no: number; reserved_until: string } | { error: string }>('bmx_reserve_copy', {
    p_release: releaseId, p_quote: quoteId, p_buyer: identityKey, p_ip: ip,
    p_max_buyer: MAX_HELD_PER_BUYER, p_max_ip: MAX_HELD_PER_IP, p_secs: QUOTE_TTL_MS / 1000,
  })
  if ('error' in held) {
    if (held.error === 'too_many_held') return fail(429, 'finish or let go of the copies you’re holding first (10 minutes)')
    return fail(409, held.error === 'sold_out' ? 'no copies are free right now' : 'this record isn’t on sale')
  }

  try {
    const inscription = copyInscription(release, held.copy_no)
    const { outputs, derivation, serverIdentityKey } = await saleOutputs(release, held.copy_no, priceSats, identityKey, quoteId)
    const saved = await updateWhere('bmx_record_copies', { quote_id: quoteId, status: 'reserved' }, { outputs, derivation, inscription, sats_total: priceSats })
    if (!saved.length) throw new Error('the reservation was lost')
    return NextResponse.json({
      quoteId,
      copy: held.copy_no,
      runSize: release.run_size,
      label: `copy ${held.copy_no} of ${release.run_size}`,
      priceUsdCents: release.price_cents,
      satoshis: priceSats,
      outputs,
      copyOutput: copyOutput(release, inscription, quoteId),
      serverIdentityKey,
      expiresAt: held.reserved_until,
    })
  } catch (e) {
    await updateWhere('bmx_record_copies', { quote_id: quoteId }, { status: 'expired' }) // give the number back at once
    throw e
  }
})

export { OPTIONS } from '@/lib/bmusic/record-shop'
