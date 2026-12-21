/**
 * Who holds a copy now. A copy is one satoshi, first locked to its buyer. Starting from that output, each spend is
 * followed to the output the same satoshi moved to (inputs and outputs line up in order), until one is unspent.
 *
 * WhatsOnChain says which transaction spent an output; the transactions themselves are checked here (hash, input,
 * satoshi position), so it can't point at the wrong output. api.1sat.app is asked as well before an output counts as
 * unspent. Any doubt throws: playback stays shut rather than open.
 */
import { createHash } from 'node:crypto'
import { PublicKey, Script, Signature, Transaction, Utils } from '@bsv/sdk'
import { isIdentityKey, parseTx } from './records'

const WOC = 'https://api.whatsonchain.com/v1/bsv/main'
const ONESAT = 'https://api.1sat.app/1sat'
/** Largest transaction read while tracing, in bytes. */
const MAX_TRACE_BYTES = 2_000_000
const MAX_MOVES = 20
/** WhatsOnChain returns up to 20 transactions a call. */
const BULK = 20
const MAX_PARENTS = 3 * BULK
const CACHE_MS = 60_000

/** The chain services didn't give a usable answer; nothing is known about the holder. */
export class HolderUnknown extends Error {}
/** The copy is somewhere no single key holds it: burned, merged into a bigger output, or locked in a contract. */
export class NoHolder extends Error {}

export type Outpoint = { txid: string; vout: number }
export type Chain = {
  /** The transaction that spent this output, or null if it is unspent. Throws when unknown. */
  spender(o: Outpoint): Promise<string | null>
  /** Raw transactions by id, each checked against its id. Throws if any is missing. */
  transactions(ids: string[]): Promise<Map<string, Transaction>>
}

// ── the chain services ────────────────────────────────────────────────────────
const isTxid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function woc(path: string, body: object): Promise<unknown> {
  for (let i = 0; ; i++) {
    const r = await fetch(`${WOC}/${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store', signal: AbortSignal.timeout(10_000),
    }).catch(() => null)
    if (r?.ok) return r.json().catch(() => null)
    if (r?.status !== 429 || i === 4) throw new HolderUnknown(`whatsonchain ${r?.status ?? 'unreachable'}`)
    await pause(1100 * (i + 1))
  }
}

export const liveChain: Chain = {
  async spender({ txid, vout }) {
    // an unspent output has no spentIn; one it has never seen says "Unknown UTXO"
    const rows = (await woc('utxos/spent', { utxos: [{ txid, vout }] })) as { utxo?: Partial<Outpoint>; spentIn?: { txid?: unknown; status?: unknown }; error?: unknown }[]
    const row = Array.isArray(rows) && rows.length === 1 ? rows[0] : null
    if (!row || row.error || row.utxo?.txid !== txid || row.utxo.vout !== vout) throw new HolderUnknown('whatsonchain gave no answer for this output')
    if (row.spentIn) {
      if (!isTxid(row.spentIn.txid) || !['confirmed', 'unconfirmed'].includes(String(row.spentIn.status))) throw new HolderUnknown(`whatsonchain: ${String(row.spentIn.status)}`)
      return row.spentIn.txid
    }
    // Second opinion. It answers null for outputs it doesn't know, so it can only overrule "unspent", never prove it.
    const r = await fetch(`${ONESAT}/txo/${txid}.${vout}/spend`, { cache: 'no-store', signal: AbortSignal.timeout(6000) }).catch(() => null)
    const second = r?.ok ? ((await r.json().catch(() => null)) as { spendTxid?: unknown } | null) : null
    if (second?.spendTxid !== null) throw new HolderUnknown(second?.spendTxid ? 'the chain services disagree' : '1sat gave no answer')
    return null
  },
  async transactions(ids) {
    const found = new Map<string, Transaction>()
    for (let i = 0; i < ids.length; i += BULK) {
      const rows = await woc('txs/hex', { txids: ids.slice(i, i + BULK) })
      for (const row of Array.isArray(rows) ? (rows as { hex?: unknown }[]) : []) {
        const tx = parseTx(row?.hex, MAX_TRACE_BYTES)
        if (tx) found.set(txidOf(row.hex as string), tx)
      }
    }
    if (ids.some((id) => !found.has(id))) throw new HolderUnknown('a transaction is missing or too large to read')
    return found
  },
}

function txidOf(hex: string): string {
  const sha = (b: Buffer) => createHash('sha256').update(b).digest()
  return sha(sha(Buffer.from(hex, 'hex'))).reverse().toString('hex')
}

// ── following the satoshi ─────────────────────────────────────────────────────
/** The output the satoshi at `from` moved to in `tx`. */
async function follow(tx: Transaction, txid: string, from: Outpoint, chain: Chain): Promise<Outpoint> {
  const vin = tx.inputs.findIndex((i) => i.sourceTXID === from.txid && i.sourceOutputIndex === from.vout)
  if (vin < 0) throw new HolderUnknown('the named transaction doesn’t spend this copy')
  const before = tx.inputs.slice(0, vin)
  const parents = [...new Set(before.map((i) => i.sourceTXID!))]
  if (parents.length > MAX_PARENTS) throw new HolderUnknown('this copy moved in a transaction with too many parts to follow')
  const txs = parents.length ? await chain.transactions(parents) : new Map<string, Transaction>()
  let position = 0
  for (const i of before) {
    const out = txs.get(i.sourceTXID!)?.outputs[i.sourceOutputIndex]
    if (!out) throw new HolderUnknown('an input doesn’t exist')
    position += out.satoshis ?? 0
  }
  for (const [vout, o] of tx.outputs.entries()) {
    const sats = o.satoshis ?? 0
    if (position < sats) {
      if (sats !== 1) throw new NoHolder('the copy was merged into a larger payment')
      return { txid, vout }
    }
    position -= sats
  }
  throw new NoHolder('the copy was spent as a network fee')
}

/** Where a copy is now, and the hash of the one key that can move it. */
export async function currentHolder(origin: Outpoint, chain: Chain = liveChain): Promise<{ outpoint: Outpoint; keyHash: string }> {
  let at = origin
  let tx = (await chain.transactions([origin.txid])).get(origin.txid)!
  for (let moves = 0; ; moves++) {
    const next = await chain.spender(at)
    if (!next) break
    if (moves === MAX_MOVES) throw new HolderUnknown('this copy has moved too many times to follow')
    tx = (await chain.transactions([next])).get(next)!
    at = await follow(tx, next, at, chain)
  }
  const out = tx.outputs[at.vout]
  const keyHash = out?.satoshis === 1 ? keyHashOf(out.lockingScript) : null
  if (!keyHash) throw new NoHolder('the copy isn’t locked to a single key')
  return { outpoint: at, keyHash }
}

/** The key hash of a pay-to-one-key script, with or without a 1Sat inscription around it and data after it. Else null. */
export function keyHashOf(script: Script): string | null {
  const c = [...script.chunks]
  /** Drop an inscription at `at`: OP_0 OP_IF, only pushes, OP_ENDIF. Anything else in it could run. */
  const dropEnvelope = (at: number) => {
    if (c[at]?.op !== 0 || c[at + 1]?.op !== 0x63) return
    const end = c.findIndex((x, i) => i > at + 1 && x.op > 0x60)
    if (c[end]?.op === 0x68) c.splice(at, end - at + 1)
  }
  dropEnvelope(0)
  dropEnvelope(5)
  const [dup, hash160, hash, equal, checksig, rest] = c
  const p2pkh = dup?.op === 0x76 && hash160?.op === 0xa9 && hash?.op === 20 && hash.data?.length === 20 && equal?.op === 0x88 && checksig?.op === 0xac
  return p2pkh && (!rest || rest.op === 0x6a) ? Utils.toHex(hash.data!) : null
}

// ── the holder's proof ────────────────────────────────────────────────────────
/** Domain-marked, because the key that signs it also holds the copy. */
export const playMessage = (releaseId: string, copy: number, n: number, ts: number) => `bMusicX record-play:${releaseId}:${copy}:${n}:${ts}`

/** True if `sig` (DER hex) is `publicKey`'s signature over sha256(message), as BRC-100 createSignature makes it. */
export function signedBy(publicKey: string, message: string, sig: string): boolean {
  if (!isIdentityKey(publicKey) || !/^[0-9a-f]{16,144}$/.test(sig)) return false
  try {
    return PublicKey.fromString(publicKey).verify(Utils.toArray(message, 'utf8'), Signature.fromDER(sig, 'hex'))
  } catch {
    return false
  }
}

export const keyHash = (publicKey: string) => PublicKey.fromString(publicKey).toHash('hex') as string

const recent = new Map<string, { at: number; hash: Promise<string> }>()

/** currentHolder(), remembered for a minute so that an album isn't traced once per track. */
export function holderOf(outpoint: string): Promise<string> {
  const hit = recent.get(outpoint)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.hash
  const [txid, vout] = outpoint.split('_')
  const hash = currentHolder({ txid, vout: Number(vout) }).then((h) => h.keyHash)
  if (recent.size >= 500) recent.clear()
  recent.set(outpoint, { at: Date.now(), hash })
  hash.catch(() => recent.delete(outpoint))
  return hash
}
