/**
 * Record shop: numbered copies of a limited run (docs/RECORD-SHOP.md). Pure rules, no database.
 * One sale = one transaction made by the buyer's wallet: it pays the artist 95%, pays the shop 5%, and inscribes a
 * small JSON record ("copy N of M") on a 1-sat output locked to the buyer's own key. The audio is never inscribed.
 */
import { OP, P2PKH, PublicKey, Script, Transaction, Utils } from '@bsv/sdk'
import { BRC29, paysQuote, serverIdentity, serverWallet, type QuoteOutput } from './server'

export const COPY_CONTENT_TYPE = 'application/vnd.bmusic.copy+json'
export const SHOP_FEE_PCT = 5
export const MAX_RUN = 10_000
export const MAX_PRICE_CENTS = 100_000
export const MAX_TRACKS = 50
/** Largest raw transaction accepted, in bytes. */
export const MAX_TX_BYTES = 200_000

export type RecordTrack = { n: number; title: string; seconds?: number }
export type RecordRelease = {
  id: string; kind: 'track' | 'album'; title: string; artist_name: string; artist_identity_key: string
  artist_payout_script: string | null; cover_url: string; tracks: RecordTrack[] | null; run_size: number; price_cents: number
}

// ── price split ───────────────────────────────────────────────────────────────
/** The shop's 5% rounds down, so the artist always gets at least 95% and the two add up to the price. */
export function shopFee(priceSats: number): { artist: number; shop: number } {
  if (!Number.isSafeInteger(priceSats) || priceSats < 1) throw new Error('price must be a whole number of sats')
  const shop = Math.floor((priceSats * SHOP_FEE_PCT) / 100)
  return { artist: priceSats - shop, shop }
}

// ── the copy ──────────────────────────────────────────────────────────────────
/** The exact JSON the buyer inscribes. Stored with the quote, so settle can check it byte for byte. */
export function copyInscription(r: RecordRelease, copy: number): string {
  if (!Number.isInteger(copy) || copy < 1 || copy > r.run_size) throw new Error('copy number is outside the run')
  return JSON.stringify({
    bmusic: 'copy', v: 1, kind: r.kind, releaseId: r.id, title: r.title, artist: r.artist_name,
    copy, runSize: r.run_size, cover: r.cover_url, ...(r.kind === 'album' ? { tracks: r.tracks ?? [] } : {}),
  })
}

/** The 1Sat envelope (hex). The copy's full locking script is this followed by P2PKH to the buyer's key. */
export const inscriptionPrefix = (content: string) =>
  new Script()
    .writeOpCode(OP.OP_0).writeOpCode(OP.OP_IF).writeBin(Utils.toArray('ord', 'utf8'))
    .writeOpCode(OP.OP_1).writeBin(Utils.toArray(COPY_CONTENT_TYPE, 'utf8'))
    .writeOpCode(OP.OP_0).writeBin(Utils.toArray(content, 'utf8'))
    .writeOpCode(OP.OP_ENDIF).toHex()

/** TODO: import P1SAT_PROTOCOL from @1sat/actions once it is installed here (value read from its 0.0.234). */
export const P1SAT_PROTOCOL: [0, string] = [0, 'onesat']

/**
 * The buyer's 1-sat output, for createAction. The buyer's wallet derives the key with
 * getPublicKey({ protocolID, keyID, counterparty: 'self', forSelf: true }) and appends P2PKH(key) to `scriptPrefix`.
 * TODO before going live: the wallet also expects an `id:` tag. The outpoint is unknown before signing, so how that
 * tag is set at mint is NOT verified. Needs one real mint and one real send-on.
 * No `collection:` tag: wallets read that as an outpoint, and a release id isn't one.
 */
export function copyOutput(r: RecordRelease, inscription: string, quoteId: string) {
  const keyID = `bmusicx-${quoteId}`
  const name = Array.from(r.title).slice(0, 60).join('')
  return {
    satoshis: 1,
    contentType: COPY_CONTENT_TYPE,
    content: inscription,
    scriptPrefix: inscriptionPrefix(inscription),
    basket: '1sat',
    protocolID: P1SAT_PROTOCOL,
    keyID,
    counterparty: 'self',
    tags: [`type:${COPY_CONTENT_TYPE}`, 'origin', 'app:bmusicx', `name:${name}`],
    // same shape as buildOrdinalCustomInstructions() in @1sat/actions
    customInstructions: JSON.stringify({ protocolID: P1SAT_PROTOCOL, keyID, counterparty: 'self', app: 'bmusicx', name }),
  }
}

// ── quote ─────────────────────────────────────────────────────────────────────
const lockTo = (publicKey: string) => new P2PKH().lock(PublicKey.fromString(publicKey).toAddress()).toHex()
const b64 = (s: string) => Utils.toBase64(Utils.toArray(s, 'utf8'))

/** BRC-29 details of the artist's payment for one copy. Fixed by release and number, so it can always be rebuilt. */
export const artistDerivation = (releaseId: string, copy: number) => ({ prefix: b64(`bmusic-record:${releaseId}`), suffix: b64(String(copy)) })

/** The payments one copy needs: artist (their address, or BRC-29 from this server) and the shop (BRC-29 from the buyer). */
export async function saleOutputs(r: RecordRelease, copy: number, priceSats: number, buyer: string, quoteId: string) {
  const { artist, shop } = shopFee(priceSats)
  let artistScript = r.artist_payout_script
  if (!artistScript) {
    const d = artistDerivation(r.id, copy)
    const { publicKey } = await serverWallet().getPublicKey({ protocolID: BRC29, keyID: `${d.prefix} ${d.suffix}`, counterparty: r.artist_identity_key })
    artistScript = lockTo(publicKey)
  }
  const outputs: QuoteOutput[] = [{ role: 'artist', lockingScript: artistScript, satoshis: artist }]
  const derivation = { prefix: b64(quoteId), suffix: b64('shop'), senderIdentityKey: buyer }
  if (shop > 0) {
    const { publicKey } = await serverWallet().getPublicKey({ protocolID: BRC29, keyID: `${derivation.prefix} ${derivation.suffix}`, counterparty: buyer, forSelf: true })
    outputs.push({ role: 'bmusic', lockingScript: lockTo(publicKey), satoshis: shop })
  }
  return { outputs, derivation, serverIdentityKey: await serverIdentity() }
}

// ── checking a signed transaction ─────────────────────────────────────────────
/** Walk a raw transaction's lengths. The SDK trusts the counts it reads, so a 9-byte body can hang it: check first. */
function wellFormed(b: Buffer): boolean {
  let p = 4
  const varint = (): number => {
    const first = b[p++]
    if (first === undefined) return NaN
    if (first < 0xfd) return first
    const size = first === 0xfd ? 2 : first === 0xfe ? 4 : 0 // 8-byte counts can't fit in a transaction this small
    if (!size || p + size > b.length) return NaN
    p += size
    return b.readUIntLE(p - size, size)
  }
  for (const [before, after] of [[36, 4], [8, 0]]) {
    const count = varint()
    if (!(count >= 1)) return false
    for (let i = 0; i < count; i++) {
      p += before
      const script = varint() // moves p itself, so it can't sit inside the next line
      p += script + after
      if (!(p <= b.length)) return false
    }
  }
  return p + 4 === b.length
}

/** Parse an untrusted raw transaction (hex; not BEEF), or null. */
export function parseTx(hex: unknown, maxBytes = MAX_TX_BYTES): Transaction | null {
  if (typeof hex !== 'string' || hex.length > maxBytes * 2 || hex.length % 2 || !/^[0-9a-f]+$/i.test(hex)) return null
  if (!wellFormed(Buffer.from(hex, 'hex'))) return null
  try {
    return Transaction.fromHex(hex)
  } catch {
    return null
  }
}

/** Check a transaction against the stored quote: every payment, and exactly one output carrying this copy. */
export function checkSale(tx: Transaction, quote: { outputs: QuoteOutput[]; inscription: string }): { error: string } | { vout: number } {
  const short = paysQuote(tx, quote.outputs)
  if (short) return { error: short }
  const prefix = inscriptionPrefix(quote.inscription)
  const found = tx.outputs.flatMap((o, vout) => {
    const script = o.lockingScript.toHex()
    return script.startsWith(prefix) ? [{ vout, sats: o.satoshis, rest: script.slice(prefix.length) }] : []
  })
  if (found.length !== 1) return { error: found.length ? 'the copy may only be inscribed once' : 'the copy’s inscription is missing or changed' }
  if (found[0].sats !== 1 || !/^76a914[0-9a-f]{40}88ac$/.test(found[0].rest)) return { error: 'the copy must be a 1-sat output locked to one key' }
  return { vout: found[0].vout }
}

// ── reading what people send ──────────────────────────────────────────────────
export const isIdentityKey = (v: unknown): v is string => {
  if (typeof v !== 'string' || !/^0[23][0-9a-f]{64}$/.test(v)) return false
  try {
    // one spelling per key: the SDK also reads out-of-range x values, which would be a second name for the same key
    const key = PublicKey.fromString(v)
    return key.validate() && key.toString() === v
  } catch {
    return false
  }
}
export const isUuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v)

/** One line of plain text, or null: no control characters, line breaks or text-direction overrides. */
export function cleanText(v: unknown, max: number): string | null {
  if (typeof v !== 'string' || v.length > max * 4) return null
  const s = v.normalize('NFC').trim()
  if (!s || s.length > max || /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(s)) return null
  return s
}

/** An https URL on a named host: no login details, port, IP address or local name. */
export function cleanUrl(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 500) return null
  try {
    const u = new URL(v)
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null
    if (!/^([a-z0-9-]+\.)+[a-z][a-z0-9-]+$/.test(u.hostname) || /\.(local|localhost|internal)$/.test(u.hostname)) return null
    return u.href.length <= 500 ? u.href : null
  } catch {
    return null
  }
}

const whole = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max

/** Check an artist's draft and turn it into a bmx_records row (without the artist's key). Unknown fields are dropped. */
export function cleanDraft(d: Record<string, unknown>): { error: string } | { row: Omit<RecordRelease, 'id' | 'artist_identity_key'> & { owns_rights: true; suno_terms_ok: true } } {
  const { kind, runSize, priceCents } = d
  if (kind !== 'track' && kind !== 'album') return { error: 'kind must be track or album' }
  const title = cleanText(d.title, 120)
  const artist = cleanText(d.artistName, 80)
  if (!title || !artist) return { error: 'title (up to 120 characters) and artistName (up to 80) are required' }
  const cover = cleanUrl(d.coverUrl)
  if (!cover) return { error: 'coverUrl must be an https link' }
  if (!whole(runSize, 1, MAX_RUN)) return { error: `runSize must be 1 to ${MAX_RUN}` }
  if (!whole(priceCents, 1, MAX_PRICE_CENTS)) return { error: `priceCents must be 1 to ${MAX_PRICE_CENTS}` }
  if (d.owns_rights !== true) return { error: 'confirm that you hold the rights to this music (owns_rights)' }
  if (d.suno_terms_ok !== true) return { error: 'confirm that your Suno plan lets you sell any music made with it (suno_terms_ok)' }

  let tracks: RecordTrack[] | null = null
  if (kind === 'album') {
    if (!Array.isArray(d.tracks) || !whole(d.tracks.length, 1, MAX_TRACKS)) return { error: `an album needs 1 to ${MAX_TRACKS} tracks` }
    tracks = []
    for (const [i, t] of (d.tracks as ({ title?: unknown; seconds?: unknown } | null)[]).entries()) {
      const name = cleanText(t?.title, 120)
      if (!name || (t?.seconds !== undefined && !whole(t.seconds, 1, 36_000))) return { error: `track ${i + 1} needs a title, and seconds (if given) must be a whole number` }
      tracks.push({ n: i + 1, title: name, ...(t?.seconds !== undefined ? { seconds: t.seconds as number } : {}) })
    }
  }

  let payout: string | null = null
  if (d.payoutAddress !== undefined) {
    try {
      if (typeof d.payoutAddress !== 'string' || !/^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(d.payoutAddress)) throw new Error()
      payout = new P2PKH().lock(d.payoutAddress).toHex()
    } catch {
      return { error: 'payoutAddress is not a valid address' }
    }
  }
  return {
    row: {
      kind, title, artist_name: artist, artist_payout_script: payout, cover_url: cover, tracks,
      run_size: runSize, price_cents: priceCents, owns_rights: true, suno_terms_ok: true,
    },
  }
}
