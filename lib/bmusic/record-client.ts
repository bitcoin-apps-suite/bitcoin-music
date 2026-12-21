/**
 * Record shop, browser side: signed requests, buying, and reading the copies a wallet holds. The wallet is any BRC-100
 * wallet. The messages here must match the comment above each route; record-client.test.ts runs them against the routes.
 */
import { P2PKH, PublicKey, Script, Transaction, Utils, type WalletInterface } from '@bsv/sdk'
import { cleanText, cleanUrl, COPY_BASKET, COPY_CONTENT_TYPE, COPY_PROTOCOL, isUuid, MAX_RUN } from './record-copy'

export type Wallet = Pick<WalletInterface, 'getPublicKey' | 'createSignature' | 'createAction' | 'listOutputs'>
export type Signer = { wallet: Wallet; identityKey: string }

type Protocol = [2, string]
const BUYER: Protocol = [2, 'bmusic record buyer']
const ARTIST: Protocol = [2, 'bmusic artist auth']
const REVIEWER: Protocol = [2, 'bmusic record reviewer']

// ── talking to the shop ───────────────────────────────────────────────────────
/** An answer that wasn't a yes. status 0 = no answer at all. The text is the shop's own. */
export class ShopError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

async function call<T>(path: string, body?: object): Promise<T> {
  let r: Response
  try {
    r = await fetch(`/api/records${path}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined)
  } catch {
    throw new ShopError(0, 'the shop didn’t answer; check your connection and try again')
  }
  const j = (await r.json().catch(() => null)) as (T & { error?: unknown }) | null
  if (!r.ok || !j) throw new ShopError(r.status, typeof j?.error === 'string' ? j.error : 'the shop can’t do that right now; try again shortly')
  return j
}

async function signedCall<T>(path: string, s: Signer, protocolID: Protocol, message: (ts: number) => string, extra: object = {}): Promise<T> {
  const ts = Date.now()
  const { signature } = await s.wallet.createSignature({ protocolID, keyID: String(ts), counterparty: 'anyone', data: Utils.toArray(message(ts), 'utf8') })
  return call<T>(path, { ...extra, identityKey: s.identityKey, ts, sig: Utils.toHex(signature) })
}

/** One plain sentence for any failure, from the shop or from the wallet. */
export function say(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e ?? '')
  if (e instanceof ShopError) {
    if (e.status === 401) return 'The shop couldn’t accept that signature. Check your device’s clock is right, then try again.'
    return `${text.charAt(0).toUpperCase()}${text.slice(1)}${/[.!?]$/.test(text) ? '' : '.'}`
  }
  if (/denied|reject|cancel|declin|refused|you said no|user closed/i.test(text)) return 'Cancelled in your wallet.'
  if (/insufficient|not enough|funds/i.test(text)) return 'Your wallet doesn’t have enough BSV for this. Top it up and try again.'
  if (/timeout|timed out/i.test(text)) return 'Your wallet didn’t answer. Open it and try again.'
  return 'Your wallet couldn’t do that. Unlock it and try again.'
}

// ── the shop ──────────────────────────────────────────────────────────────────
export type Track = { n: number; title: string; seconds: number | null }
export type ShopRecord = {
  id: string; kind: 'track' | 'album'; title: string; artist: string; cover: string
  runSize: number; copiesLeft: number; priceUsdCents: number
}
export type FullRecord = ShopRecord & { status: 'on_sale' | 'closed'; tracks: Track[] }

export const catalogue = () => call<{ records: ShopRecord[] }>('').then((r) => r.records)
export const oneRecord = (id: string) => call<FullRecord>(`/${id}`)
export const previewUrl = (id: string, n: number) => `/api/records/${id}/preview/${n}`

// ── copies ────────────────────────────────────────────────────────────────────
/** How the wallet finds a copy's key again: saved with the copy when it was bought. */
type KeyArgs = { protocolID: Protocol; keyID: string; counterparty: string }
export type Copy = {
  releaseId: string; copy: number; runSize: number; title: string; artist: string; cover: string | null; tracks: Track[]; key: KeyArgs
}

/** Read the record inscribed on a copy. Anything odd is null: other apps can put things in the same basket. */
export function readCopy(lockingScript: string, customInstructions: string): Copy | null {
  try {
    const chunks = Script.fromHex(lockingScript).chunks
    const text = (i: number) => Utils.toUTF8(chunks[i]?.data ?? [])
    if (text(2) !== 'ord' || text(4) !== COPY_CONTENT_TYPE) return null
    const j = JSON.parse(text(6)) as Record<string, unknown>
    const k = JSON.parse(customInstructions) as Record<string, unknown>
    const title = cleanText(j.title, 120)
    const artist = cleanText(j.artist, 80)
    const number = (v: unknown) => (Number.isInteger(v) && (v as number) >= 1 && (v as number) <= MAX_RUN ? (v as number) : null)
    const [copy, runSize] = [number(j.copy), number(j.runSize)]
    if (!isUuid(j.releaseId) || !title || !artist || !copy || !runSize || typeof k.keyID !== 'string') return null
    const tracks = Array.isArray(j.tracks) ? j.tracks : [{ n: 1, title }]
    return {
      releaseId: j.releaseId, copy, runSize, title, artist, cover: cleanUrl(j.cover),
      tracks: tracks.map((t, i) => ({ n: i + 1, title: cleanText(t?.title, 120) ?? `Track ${i + 1}`, seconds: null })),
      key: { protocolID: COPY_PROTOCOL, keyID: k.keyID, counterparty: 'self' },
    }
  } catch {
    return null
  }
}

/** Every copy in this wallet, newest first. The wallet asks its owner the first time. */
export async function copiesIn(wallet: Wallet): Promise<Copy[]> {
  const copies: Copy[] = []
  for (let offset = 0; ; ) {
    const page = await wallet.listOutputs({ basket: COPY_BASKET, include: 'locking scripts', includeCustomInstructions: true, limit: 1000, offset })
    for (const o of page.outputs) {
      const copy = o.lockingScript && o.customInstructions ? readCopy(o.lockingScript, o.customInstructions) : null
      if (copy) copies.push(copy)
    }
    offset += page.outputs.length
    if (!page.outputs.length || offset >= page.totalOutputs) return copies.reverse()
  }
}

export type Link = { url: string; seconds: number; expiresAt: string }

/** A link to a full track, signed with the key the copy is locked to. */
export async function playLink(wallet: Wallet, c: Copy, n: number): Promise<Link> {
  const { publicKey } = await wallet.getPublicKey({ ...c.key, forSelf: true })
  const ts = Date.now()
  const { signature } = await wallet.createSignature({ ...c.key, data: Utils.toArray(`bMusicX record-play:${c.releaseId}:${c.copy}:${n}:${ts}`, 'utf8') })
  return call<Link>(`/${c.releaseId}/play`, { copy: c.copy, n, publicKey, ts, sig: Utils.toHex(signature) })
}

// ── buying ────────────────────────────────────────────────────────────────────
export type Quote = {
  quoteId: string; copy: number; runSize: number; label: string; priceUsdCents: number; satoshis: number; expiresAt: string
  outputs: { role: string; lockingScript: string; satoshis: number }[]
  copyOutput: { satoshis: number; scriptPrefix: string; basket: string; protocolID: Protocol; keyID: string; counterparty: string; tags: string[]; customInstructions: string }
}
/**
 * A purchase in progress, kept in this browser so a reload can carry on. Once `rawTx` is there the wallet has made the
 * payment: only ever send that same one again, never make another.
 */
export type Purchase = { releaseId: string; title: string; identityKey: string; quote: Quote; rawTx?: string; txid?: string; paid?: boolean }

const STORE = 'bmx:record-purchase:'
export const purchases = {
  get(releaseId: string): Purchase | null {
    try {
      return JSON.parse(localStorage.getItem(STORE + releaseId) ?? 'null') as Purchase | null
    } catch {
      return null
    }
  },
  save(p: Purchase) {
    localStorage.setItem(STORE + p.releaseId, JSON.stringify(p))
  },
  drop(releaseId: string) {
    localStorage.removeItem(STORE + releaseId)
  },
}

/** Hold the next copy for 10 minutes. */
export async function reserve(s: Signer, r: Pick<ShopRecord, 'id' | 'title'>): Promise<Purchase> {
  const quote = await signedCall<Quote>('/quote', s, BUYER, (ts) => `record-quote:${r.id}:${ts}`, { releaseId: r.id })
  const p = { releaseId: r.id, title: r.title, identityKey: s.identityKey, quote }
  purchases.save(p)
  return p
}

/** The wallet makes one transaction that pays the artist and the shop and holds the copy. It isn't sent yet. */
export async function makePayment(wallet: Wallet, p: Purchase): Promise<Purchase> {
  const { quote } = p
  const c = quote.copyOutput
  const { publicKey } = await wallet.getPublicKey({ protocolID: c.protocolID, keyID: c.keyID, counterparty: c.counterparty, forSelf: true })
  const toMe = new P2PKH().lock(PublicKey.fromString(publicKey).toAddress()).toHex()
  const { tx } = await wallet.createAction({
    description: `Buy ${quote.label}`,
    outputs: [
      ...quote.outputs.map((o) => ({ lockingScript: o.lockingScript, satoshis: o.satoshis, outputDescription: o.role === 'artist' ? 'to the artist' : 'to the shop' })),
      { lockingScript: c.scriptPrefix + toMe, satoshis: c.satoshis, outputDescription: quote.label, basket: c.basket, tags: c.tags, customInstructions: c.customInstructions },
    ],
    options: { noSend: true },
  })
  if (!tx) throw new Error('the wallet gave no transaction')
  const made = Transaction.fromAtomicBEEF(Array.from(tx))
  const paid = { ...p, rawTx: made.toHex(), txid: made.id('hex') }
  purchases.save(paid)
  return paid
}

/** Ask the shop to check the payment and send it. Safe to repeat. */
export async function settle(p: Purchase): Promise<Purchase> {
  await call('/settle', { quoteId: p.quote.quoteId, rawTx: p.rawTx })
  const done = { ...p, paid: true }
  purchases.save(done)
  return done
}

/** Tell the wallet its transaction has gone out, then forget the purchase. If the wallet is away, the next visit does it. */
export async function finish(wallet: Wallet, p: Purchase): Promise<void> {
  await wallet.createAction({ description: `Buy ${p.quote.label}`, options: { sendWith: [p.txid!] } })
  purchases.drop(p.releaseId)
}

/** The copy a finished purchase bought, without asking the wallet to list anything. */
export const boughtCopy = (p: Purchase, r: Pick<FullRecord, 'artist' | 'cover' | 'tracks'>): Copy => ({
  releaseId: p.releaseId, copy: p.quote.copy, runSize: p.quote.runSize, title: p.title, artist: r.artist, cover: r.cover, tracks: r.tracks,
  key: { protocolID: p.quote.copyOutput.protocolID, keyID: p.quote.copyOutput.keyID, counterparty: p.quote.copyOutput.counterparty },
})

// ── artists ───────────────────────────────────────────────────────────────────
export type Draft = {
  kind: 'track' | 'album'; title: string; artistName: string; coverUrl: string; runSize: number; priceCents: number
  tracks?: { title: string }[]; payoutAddress: string; owns_rights: true; suno_terms_ok: true
}
export type Release = {
  id: string; kind: 'track' | 'album'; title: string; status: 'draft' | 'review' | 'on_sale' | 'closed' | 'removed'
  runSize: number; priceUsdCents: number; note: string | null; tracks: (Track & { uploaded: boolean })[]; submittedAt: string | null; createdAt: string
}
export type Slot = { uploadId: string; n: number; url: string; method: string; headers: Record<string, string>; maxBytes: number }

export function saveDraft(s: Signer, d: Draft) {
  const draft = JSON.stringify(d) // the exact text is what's signed
  return signedCall<{ releaseId: string }>('/releases', s, ARTIST, (ts) => `record-release:${ts}:${draft}`, { draft })
}
export const myReleases = (s: Signer) => signedCall<{ releases: Release[] }>('/releases/mine', s, ARTIST, (ts) => `record-mine:${ts}`).then((r) => r.releases)
export const uploadSlot = (s: Signer, id: string, n: number) =>
  signedCall<Slot>(`/releases/${id}/audio`, s, ARTIST, (ts) => `record-audio-upload:${id}:${n}:${ts}`, { n })
export const confirmUpload = (s: Signer, id: string, n: number, uploadId: string) =>
  signedCall<{ n: number; seconds: number }>(`/releases/${id}/audio/confirm`, s, ARTIST, (ts) => `record-audio-confirm:${id}:${n}:${uploadId}:${ts}`, { n, uploadId })
export const sendForReview = (s: Signer, id: string) => signedCall<{ status: 'review' }>(`/releases/${id}/publish`, s, ARTIST, (ts) => `record-publish:${id}:${ts}`)

/** PUT the file straight to storage. XHR, because fetch can't report upload progress. */
export const putFile = (slot: Slot, file: Blob, progress: (part: number) => void) =>
  new Promise<void>((resolve, reject) => {
    const x = new XMLHttpRequest()
    const failed = () => reject(new ShopError(x.status, 'the upload stopped; check your connection and try again'))
    x.open('PUT', slot.url)
    for (const [k, v] of Object.entries(slot.headers)) x.setRequestHeader(k, v)
    x.upload.onprogress = (e) => { if (e.lengthComputable) progress(e.loaded / e.total) }
    x.onload = () => (x.status >= 200 && x.status < 300 ? resolve() : failed())
    x.onerror = x.onabort = failed
    x.send(file)
  })

// ── reviewers ─────────────────────────────────────────────────────────────────
export type ReviewStatus = 'review' | 'on_sale' | 'closed' | 'removed'
export type ReviewAction = 'approve' | 'reject' | 'close' | 'remove'
export type Submission = {
  id: string; revision: number; kind: 'track' | 'album'; title: string; artist: string; artistIdentityKey: string; cover: string
  tracks: Track[]; runSize: number; priceUsdCents: number; submittedAt: string | null; note: string | null
}

export const reviewList = (s: Signer, status: ReviewStatus) =>
  signedCall<{ releases: Submission[] }>('/review', s, REVIEWER, (ts) => `record-review-list:${status}:${ts}`, { status }).then((r) => r.releases)
export const reviewLink = (s: Signer, id: string, n: number) =>
  signedCall<Link & { revision: number }>(`/review/${id}/audio`, s, REVIEWER, (ts) => `record-review-audio:${id}:${n}:${ts}`, { n })
export const decide = (s: Signer, r: Pick<Submission, 'id' | 'revision'>, action: ReviewAction, reason = '') =>
  signedCall<{ status: string }>(`/review/${r.id}`, s, REVIEWER, (ts) => `record-review:${r.id}:${r.revision}:${action}:${ts}:${reason}`, { action, revision: r.revision, ...(reason ? { reason } : {}) })
