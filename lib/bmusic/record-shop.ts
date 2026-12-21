/**
 * Record shop, server side: the switch, request guards, rate limits and network check shared by app/api/records/*.
 * Every request field is treated as hostile. Off unless RECORD_SHOP_ON=1.
 */
import { createHmac } from 'node:crypto'
import { NextResponse } from 'next/server'
import { query, rpc } from './db'
import type { QuoteOutput } from './server'

export const recordShopOn = () => process.env.RECORD_SHOP_ON === '1'

/** What a buyer signs to ask for a quote: utf8("record-quote:<releaseId>:<ts>"), keyID = String(ts), counterparty 'anyone'. */
export const BUYER_AUTH_PROTOCOL: [2, string] = [2, 'bmusic record buyer']

/** Unpaid copies one buyer key, or one network address, may hold at once. Keys are free to make, so both count. */
export const MAX_HELD_PER_BUYER = 3
export const MAX_HELD_PER_IP = 20

export type CopyRow = {
  release_id: string; copy_no: number; quote_id: string; buyer_identity_key: string
  status: 'reserved' | 'settling' | 'paid' | 'delivered' | 'expired'; reserved_until: string
  outputs: QuoteOutput[] | null; inscription: string | null; txid: string | null; outpoint: string | null
}

export const fail = (status: number, error: string) => NextResponse.json({ error }, { status })
export const tooMany = () => NextResponse.json({ error: 'too many requests; wait a few minutes' }, { status: 429, headers: { 'retry-after': '600' } })

/** Wrap a route: 404 while the shop is off, and no internal error text ever reaches the caller. */
export const shopRoute = <A extends unknown[]>(handler: (request: Request, ...rest: A) => Promise<Response>) =>
  async (request: Request, ...rest: A): Promise<Response> => {
    if (!recordShopOn()) return fail(404, 'not found')
    try {
      return await handler(request, ...rest)
    } catch (e) {
      console.error('record shop:', e instanceof Error ? e.message : e)
      return fail(503, 'the record shop can’t do that right now; try again shortly')
    }
  }

/** CORS preflight (headers come from next.config.js); 404 while the shop is off. */
export const OPTIONS = shopRoute(async () => new Response(null, { status: 204 }))

/** Read a JSON object of at most `max` bytes, stopping as soon as it runs over. Null = too big or not an object. */
export async function readJson(request: Request, max: number): Promise<Record<string, unknown> | null> {
  if (Number(request.headers.get('content-length') ?? 0) > max || !request.body) return null
  const parts: Uint8Array[] = []
  let size = 0
  try {
    for (const reader = request.body.getReader(); ; ) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > max) {
        await reader.cancel()
        return null
      }
      parts.push(value)
    }
    const v: unknown = JSON.parse(Buffer.concat(parts).toString('utf8'))
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** The /64 of an IPv6 address (one connection can use all of it); IPv4 as it is. */
export function networkOf(ip: string): string {
  if (!ip.includes(':') || ip.includes('.')) return ip
  const [head, tail] = ip.split('::').map((s) => (s ? s.split(':') : []))
  const full = tail ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail] : head
  return full.slice(0, 4).map((h) => parseInt(h, 16).toString(16)).join(':')
}

/** The caller's network, keyed-hashed so no address is stored. Vercel sets x-forwarded-for itself; other hosts must too. */
export function ipHash(request: Request): string {
  const secret = process.env.BMUSIC_KEYSTORE_SECRET
  if (!secret) throw new Error('BMUSIC_KEYSTORE_SECRET is not set')
  const ip = (request.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || 'unknown'
  return createHmac('sha256', secret).update(`record shop ip:${networkOf(ip)}`).digest('hex').slice(0, 32)
}

/** Count one request against `bucket`; false once it is over `max` per `secs`. */
export const within = (bucket: string, max: number, secs = 600) => rpc<boolean>('bmx_rate_hit', { p_bucket: bucket, p_max: max, p_secs: secs })

/**
 * True once the network itself knows the transaction. broadcastStrict() reads any "already…" or "…known" reply as
 * success, which also fits "already spent" and "unknown parent", so a copy is only marked paid after this check.
 */
export async function onNetwork(txid: string, tries = 3): Promise<boolean> {
  const get = (url: string) => fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(4000) })
  for (let i = 0; i < tries; i++) {
    if (i) await new Promise((r) => setTimeout(r, 1000))
    try {
      const j = (await (await get(`https://arc.gorillapool.io/v1/tx/${txid}`)).json()) as { txStatus?: string }
      if (j.txStatus === 'SEEN_ON_NETWORK' || j.txStatus === 'MINED') return true
    } catch {}
    try {
      if ((await get(`https://api.whatsonchain.com/v1/bsv/main/tx/hash/${txid}`)).ok) return true
    } catch {}
  }
  return false
}

/**
 * Did this key buy a copy of this release here? Returns the copies it bought.
 * TODO (next phase): serve the full audio to owners behind this check. It must also look at who holds the copy's
 * outpoint now, because a copy can be sent on; this table only knows who bought it.
 */
export const copiesBoughtBy = (identityKey: string, releaseId: string) =>
  query<Pick<CopyRow, 'copy_no' | 'outpoint'>>(
    `bmx_record_copies?release_id=eq.${encodeURIComponent(releaseId)}&buyer_identity_key=eq.${encodeURIComponent(identityKey)}&status=in.(paid,delivered)&select=copy_no,outpoint&order=copy_no`,
  )
