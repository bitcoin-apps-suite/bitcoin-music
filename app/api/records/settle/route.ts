import { NextResponse } from 'next/server'
import { getOne, updateWhere } from '@/lib/bmusic/db'
import { fail, ipHash, onNetwork, readJson, shopRoute, tooMany, within, type CopyRow } from '@/lib/bmusic/record-shop'
import { checkSale, MAX_TX_BYTES, parseTx } from '@/lib/bmusic/records'
import { broadcastStrict } from '@/lib/bmusic/server'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/** A payment already on the network is still honoured this long after its quote ran out, if the number is still free. */
const LATE_MS = 60 * 60_000

/**
 * Settle a quote. Body: { quoteId, rawTx } (hex of the signed transaction, not BEEF).
 * Checks it against the STORED quote, claims the copy, broadcasts, and marks it paid once the network has it.
 * Safe to call twice: the same transaction always gets the same answer, and after an error the buyer calls again
 * with the same transaction rather than paying again.
 */
export const POST = shopRoute(async (request) => {
  const b = await readJson(request, MAX_TX_BYTES * 2 + 1024)
  if (!b || typeof b.quoteId !== 'string' || !/^[0-9a-f]{32}$/.test(b.quoteId)) return fail(400, 'quoteId and rawTx (hex) are required')
  const quoteId = b.quoteId
  if (!(await within(`settle:ip:${ipHash(request)}`, 60))) return tooMany()
  const tx = parseTx(b.rawTx)
  if (!tx) return fail(400, 'rawTx must be a raw transaction in hex')
  const txid = tx.id('hex')

  const row = await getOne<CopyRow>('bmx_record_copies', 'quote_id', quoteId)
  if (!row?.outputs || !row.inscription || row.status === 'expired') return fail(410, 'quote unknown or expired; ask for a new one')
  const done = (outpoint: string) => NextResponse.json({ txid, outpoint, releaseId: row.release_id, copy: row.copy_no, status: 'paid' })
  if (row.status !== 'reserved' && row.txid !== txid) return fail(409, 'another transaction has already been used for this quote')
  if (row.status === 'paid' || row.status === 'delivered') return done(row.outpoint!)

  const sale = checkSale(tx, { outputs: row.outputs, inscription: row.inscription })
  if ('error' in sale) return fail(402, sale.error)
  const outpoint = `${txid}_${sale.vout}`

  if (row.status === 'reserved') {
    const release = await getOne<{ status: string }>('bmx_records', 'id', row.release_id, 'status')
    if (release?.status === 'removed' && !(await onNetwork(txid, 1))) return fail(410, 'this record is no longer sold; your payment was not sent')
    const late = Date.now() - Date.parse(row.reserved_until)
    if (late > 0 && (late > LATE_MS || !(await onNetwork(txid, 1)))) return fail(410, 'quote expired; ask for a new one')
    // Claim before broadcasting: from here the number can't be given to anyone else.
    let claimed: unknown[]
    try {
      claimed = await updateWhere('bmx_record_copies', { quote_id: quoteId, status: 'reserved' }, { status: 'settling', txid, outpoint })
    } catch (e) {
      if (e instanceof Error && /unique|duplicate/i.test(e.message)) return fail(409, 'this transaction already paid for another copy')
      throw e
    }
    if (!claimed.length) return fail(409, 'this quote is being settled; try again in a moment')
  }

  let problem = ''
  try {
    await broadcastStrict(tx.toHex())
  } catch (e) {
    problem = e instanceof Error ? e.message : 'broadcast failed'
  }
  if (!(await onNetwork(txid))) {
    console.error('record shop: not on the network', txid, problem)
    await updateWhere('bmx_record_copies', { quote_id: quoteId, txid, status: 'settling' }, { status: 'reserved' })
    return fail(502, 'the network hasn’t accepted this transaction; send the same one again, don’t pay twice')
  }
  // If this write fails the row stays 'settling', which is never handed out again; calling settle again finishes it.
  const paid = await updateWhere('bmx_record_copies', { quote_id: quoteId, txid }, { status: 'paid', paid_at: new Date().toISOString() })
  if (!paid.length) {
    console.error('record shop: PAID BUT NOT RECORDED', quoteId, txid)
    return fail(409, 'your payment went through but the copy number had moved on; contact the shop with this transaction id: ' + txid)
  }
  return done(outpoint)
})

export { OPTIONS } from '@/lib/bmusic/record-shop'
