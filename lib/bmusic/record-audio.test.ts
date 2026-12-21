// Run: bun test lib/bmusic/record-audio.test.ts  (node:test API; no real keys, database, storage or network)
import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { P2PKH, PrivateKey, ProtoWallet, PublicKey, Script, Transaction, Utils } from '@bsv/sdk'
import { ARTIST_AUTH_PROTOCOL } from './listeners'
import { byteRange, readFrame, readMp3 } from './mp3'
import { afterReview, isReviewer, MAX_DRAFTS, missingAudio, ownersCanPlay, REVIEWER_AUTH_PROTOCOL, trackList, trackNo, type RecordStatus, type ReviewAction } from './record-audio'
import { currentHolder, HolderUnknown, keyHash, keyHashOf, liveChain, NoHolder, playMessage, signedBy, type Chain, type Outpoint } from './record-holder'
import { COPY_PROTOCOL } from './record-copy'
import { inscriptionPrefix } from './records'
import { MAX_AUDIO_BYTES } from './storage'
import { POST as createRoute } from '@/app/api/records/releases/route'
import { POST as slotRoute } from '@/app/api/records/releases/[releaseId]/audio/route'
import { POST as confirmRoute } from '@/app/api/records/releases/[releaseId]/audio/confirm/route'
import { POST as publishRoute } from '@/app/api/records/releases/[releaseId]/publish/route'
import { POST as mineRoute } from '@/app/api/records/releases/mine/route'
import { POST as listRoute } from '@/app/api/records/review/route'
import { POST as reviewRoute } from '@/app/api/records/review/[releaseId]/route'
import { POST as hearRoute } from '@/app/api/records/review/[releaseId]/audio/route'
import { POST as playRoute } from '@/app/api/records/[releaseId]/play/route'
import { GET as previewRoute } from '@/app/api/records/[releaseId]/preview/[track]/route'

process.env.BMUSIC_KEYSTORE_SECRET = '0'.repeat(64)
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://db.test'
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key'

const artist = PrivateKey.fromRandom()
const reviewer = PrivateKey.fromRandom()
const id = (k: PrivateKey) => k.toPublicKey().toString()
const releaseId = '11111111-2222-4333-8444-555555555555'
const uploadId = '99999999-2222-4333-8444-555555555555'

// ── MP3 ───────────────────────────────────────────────────────────────────────
/** MPEG 1 Layer III, 128 kbps, 44.1 kHz: 417-byte frames (418 padded), 26.12 ms each. */
const frame = (first: number, pad = 0) => {
  const f = Buffer.alloc(417 + pad, 1)
  f.set([0xff, 0xfb, 0x90 | (pad << 1), 0x00, first])
  return f
}
const song = (frames: number) => Buffer.concat(Array.from({ length: frames }, (_, i) => frame(i % 250, i % 2)))
const id3 = (size: number) => Buffer.concat([Buffer.from([0x49, 0x44, 0x33, 3, 0, 0, (size >> 21) & 127, (size >> 14) & 127, (size >> 7) & 127, size & 127]), Buffer.alloc(size, 0xff)])
const good = (b: Buffer) => {
  const r = readMp3(b)
  assert.ok(!('error' in r), JSON.stringify(r))
  return r
}

test('mp3: length, and a 30-second preview on whole frames', () => {
  const body = song(8000)
  const r = good(body)
  assert.equal(r.seconds, 209)
  assert.equal(Math.round(((r.preview[1] - r.preview[0] + 1) / body.length) * 209), 30)
  assert.ok(readFrame(body, r.preview[0]) && readFrame(body, r.preview[1] + 1))
  assert.ok(r.preview[0] > 0)

  // tags at either end, padding after the tag and an Info frame change nothing but the offsets
  const info = frame(0)
  info.write('Info', 36, 'latin1')
  const tag = Buffer.concat([id3(5000), Buffer.alloc(300)])
  const wrapped = good(Buffer.concat([tag, info, body, Buffer.from('TAG'.padEnd(128, ' '))]))
  assert.equal(wrapped.seconds, 209)
  assert.equal(wrapped.preview[0], r.preview[0] + tag.length + info.length)

  const short = good(song(800)) // 21 seconds: never more than half
  assert.equal(short.preview[0], 0)
  assert.ok(short.preview[1] + 1 <= song(800).length / 2 + 418)
})

test('mp3: refuses anything that only looks like one', () => {
  const refused = (b: Buffer, why: RegExp) => {
    const r = readMp3(b)
    assert.ok('error' in r && why.test(r.error), JSON.stringify(r))
  }
  refused(Buffer.alloc(0), /isn’t an MP3/)
  refused(Buffer.alloc(300_000, 0xff), /isn’t an MP3/)
  refused(Buffer.from('RIFF....WAVEfmt '), /isn’t an MP3/)
  refused(id3(1000), /isn’t an MP3/) // a tag with nothing after it
  refused(Buffer.concat([id3(1000).subarray(0, 6), Buffer.alloc(4, 0xff), song(500)]), /isn’t an MP3/)
  refused(song(100), /at least 5/)
  refused(Buffer.concat([song(1000), Buffer.alloc(100_000, 7)]), /damaged/)
  refused(Buffer.concat([frame(0), Buffer.alloc(100_000, 7)]), /damaged/)
  for (const [i, v] of [[1, 0xf9], [1, 0xfd], [1, 0xeb], [2, 0xf0], [2, 0x00], [2, 0x9c], [3, 0x02]]) { // layer, version, bitrate, rate, emphasis
    const f = frame(0)
    f[i] = v
    assert.equal(readFrame(f, 0), null, `${i} ${v}`)
  }
  const started = Date.now()
  refused(Buffer.concat(Array.from({ length: 400_000 }, () => id3(0))), /isn’t an MP3/)
  assert.ok(Date.now() - started < 1500)
})

test('byte ranges', () => {
  assert.equal(byteRange(null, 100), null)
  assert.equal(byteRange('bytes=0-1,5-6', 100), null)
  assert.deepEqual(byteRange('bytes=0-', 100), [0, 99])
  assert.deepEqual(byteRange('bytes=10-19', 100), [10, 19])
  assert.deepEqual(byteRange('bytes=90-500', 100), [90, 99])
  assert.deepEqual(byteRange('bytes=-10', 100), [90, 99])
  for (const bad of ['bytes=100-', 'bytes=9-3', 'bytes=-0']) assert.equal(byteRange(bad, 100), 'bad')
})

// ── review rules ──────────────────────────────────────────────────────────────
test('review: only these steps are allowed', () => {
  const all: RecordStatus[] = ['draft', 'review', 'on_sale', 'closed', 'removed']
  const table = (['approve', 'reject', 'close', 'remove'] as ReviewAction[]).map((a) => [a, all.map((s) => afterReview(a, s))])
  assert.deepEqual(Object.fromEntries(table), {
    approve: [null, 'on_sale', null, null, null],
    reject: [null, 'draft', null, null, null],
    close: [null, null, 'closed', null, null],
    remove: [null, 'removed', 'removed', 'removed', null],
  })
  assert.deepEqual(all.filter(ownersCanPlay), ['on_sale', 'closed'])
})

test('reviewers: nobody unless named', () => {
  for (const [list, yes] of [[undefined, false], ['', false], [',', false], ['*', false], [id(artist), false], [` ${id(artist)} , ${id(reviewer)}`, true]] as const) {
    if (list === undefined) delete process.env.RECORD_SHOP_REVIEWERS
    else process.env.RECORD_SHOP_REVIEWERS = list
    assert.equal(isReviewer(id(reviewer)), yes)
    assert.equal(isReviewer(''), false)
  }
})

test('tracks: numbering, lengths and what is missing', () => {
  const ref = { path: 'p', bytes: 1, seconds: 61, preview: [0, 1] as [number, number] }
  const album = { title: 'A', tracks: [{ n: 1, title: 'One' }, { n: 2, title: 'Two' }], audio_refs: { 2: ref } }
  assert.deepEqual(trackList(album), [{ n: 1, title: 'One', seconds: null }, { n: 2, title: 'Two', seconds: 61 }])
  assert.deepEqual(missingAudio(album), [1])
  assert.deepEqual(missingAudio({ title: 'S', tracks: null, audio_refs: null }), [1])
  assert.deepEqual(missingAudio({ title: 'S', tracks: null, audio_refs: { 1: ref } }), [])
  assert.deepEqual(['1', 50, '01', '0', '-1', '1.5', 'x', 0, 1.5, 100, null].map(trackNo), [1, 50, null, null, null, null, null, null, null, null, null])
})

// ── who holds the copy ────────────────────────────────────────────────────────
const lock = (k: PrivateKey) => new P2PKH().lock(k.toAddress()).toHex()
const envelope = inscriptionPrefix('{"bmusic":"copy"}')
type Out = [script: string, sats: number]
const makeTx = (inputs: Outpoint[], outs: Out[]) => {
  const tx = new Transaction()
  for (const i of inputs) tx.addInput({ sourceTXID: i.txid, sourceOutputIndex: i.vout, unlockingScript: Script.fromHex('51') as never, sequence: 0xffffffff })
  for (const [hex, satoshis] of outs) tx.addOutput({ lockingScript: Script.fromHex(hex) as never, satoshis })
  return tx
}
const at = (tx: Transaction, vout: number): Outpoint => ({ txid: tx.id('hex'), vout })
const coin: Outpoint = { txid: 'cd'.repeat(32), vout: 0 }
/** A chain that knows exactly these transactions. */
const chainOf = (...txs: Transaction[]): Chain => {
  const byId = new Map(txs.map((t) => [t.id('hex'), t]))
  return {
    spender: async (o) => txs.find((t) => t.inputs.some((i) => i.sourceTXID === o.txid && i.sourceOutputIndex === o.vout))?.id('hex') ?? null,
    transactions: async (ids) => {
      if (ids.some((i) => !byId.has(i))) throw new HolderUnknown('missing')
      return byId
    },
  }
}
const [a, b, c] = [PrivateKey.fromRandom(), PrivateKey.fromRandom(), PrivateKey.fromRandom()]
const hashOf = (k: PrivateKey) => keyHash(id(k))
const mint = makeTx([coin], [[lock(c), 95_000], [lock(c), 5_000], [envelope + lock(a), 1], [lock(a), 700]])
const origin = at(mint, 2)

test('holder: the buyer until it moves, then whoever it moved to', async () => {
  assert.deepEqual(await currentHolder(origin, chainOf(mint)), { outpoint: origin, keyHash: hashOf(a) })

  // the copy is input 1 behind a 700-sat coin, so its satoshi is number 700: past the 600 and the 100, into output 2
  const toB = makeTx([at(mint, 3), origin], [[lock(c), 600], [lock(c), 100], [lock(b), 1]])
  assert.deepEqual(await currentHolder(origin, chainOf(mint, toB)), { outpoint: at(toB, 2), keyHash: hashOf(b) })

  const toC = makeTx([at(toB, 2), at(toB, 0)], [[lock(c), 1], [lock(b), 500]])
  assert.equal((await currentHolder(origin, chainOf(mint, toB, toC))).keyHash, hashOf(c))
})

test('holder: a 1-sat output that isn’t this satoshi doesn’t count', async () => {
  // output 0 looks like a copy sent to b, but the satoshi itself went to c in output 1
  const other = makeTx([coin], [[lock(b), 1]])
  const swap = makeTx([at(other, 0), origin], [[lock(b), 1], [lock(c), 1]])
  assert.equal((await currentHolder(origin, chainOf(mint, other, swap))).keyHash, hashOf(c))
})

test('holder: nobody when it is merged, burned or locked in a contract; unknown when the answer doesn’t add up', async () => {
  const go = (t: Transaction, chain = chainOf(mint, t)) => currentHolder(origin, chain)
  await assert.rejects(go(makeTx([origin, at(mint, 3)], [[lock(b), 650]])), NoHolder)
  await assert.rejects(go(makeTx([at(mint, 3), origin], [[lock(b), 600]])), NoHolder)
  await assert.rejects(go(makeTx([origin], [['51', 1]])), NoHolder)
  const unrelated = makeTx([at(mint, 3)], [[lock(b), 1]])
  await assert.rejects(go(unrelated, { ...chainOf(mint, unrelated), spender: async () => unrelated.id('hex') }), HolderUnknown)
  await assert.rejects(currentHolder(origin, { ...chainOf(mint), spender: async () => { throw new HolderUnknown('down') } }), HolderUnknown)
  await assert.rejects(currentHolder(origin, chainOf()), HolderUnknown)

  const moves = [mint]
  for (let i = 0; i < 21; i++) moves.push(makeTx([i ? at(moves[i], 0) : origin], [[lock(b), 1]]))
  assert.equal((await currentHolder(origin, chainOf(...moves.slice(0, 21)))).keyHash, hashOf(b))
  await assert.rejects(currentHolder(origin, chainOf(...moves)), HolderUnknown)
})

test('scripts: one key, with or without an inscription; nothing else', () => {
  const p = lock(a)
  for (const ok of [p, envelope + p, p + envelope, p + '6a03616263']) assert.equal(keyHashOf(Script.fromHex(ok)), hashOf(a))
  // OP_ELSE inside the envelope would run what follows it
  for (const bad of ['51', p + '51', '51' + p, envelope, envelope + '51' + p, '0063036f7264675168' + p, p.replace(/ac$/, 'ad'), '6a' + p]) assert.equal(keyHashOf(Script.fromHex(bad)), null, bad)
})

test('proof: the wallet’s own derived key signs, for this copy and track only', async () => {
  const wallet = new ProtoWallet(a)
  const sender = PrivateKey.fromRandom()
  for (const args of [
    { protocolID: COPY_PROTOCOL, keyID: 'bmusicx-' + 'ab'.repeat(16), counterparty: 'self' }, // the buyer
    { protocolID: COPY_PROTOCOL, keyID: 'sent-on', counterparty: id(sender) }, // someone it was sent to
  ]) {
    const { publicKey } = await wallet.getPublicKey({ ...args, forSelf: true })
    const message = playMessage(releaseId, 7, 1, 1000)
    const sig = Utils.toHex((await wallet.createSignature({ ...args, data: Utils.toArray(message, 'utf8') })).signature)
    assert.equal(signedBy(publicKey, message, sig), true)
    assert.equal(keyHash(publicKey), keyHashOf(new P2PKH().lock(PublicKey.fromString(publicKey).toAddress())))
    for (const other of [playMessage(releaseId, 8, 1, 1000), playMessage(releaseId, 7, 2, 1000), playMessage(releaseId, 7, 1, 1001)]) assert.equal(signedBy(publicKey, other, sig), false)
    assert.equal(signedBy(id(b), message, sig), false)
    for (const bad of ['', 'zz', '00'.repeat(70), sig + '00'.repeat(80)]) assert.equal(signedBy(publicKey, message, bad), false)
  }
})

test('chain services: any answer that isn’t a clear one is refused', async () => {
  const o: Outpoint = { txid: 'ab'.repeat(32), vout: 1 }
  const spentBy = 'ef'.repeat(32)
  const row = (extra: object) => [{ utxo: o, error: '', ...extra }]
  const ask = async (woc: () => Response, second: () => Response) => {
    const real = globalThis.fetch
    globalThis.fetch = (async (u: string) => (String(u).includes('whatsonchain') ? woc() : second())) as never
    try {
      return await liveChain.spender(o)
    } finally {
      globalThis.fetch = real
    }
  }
  const unspent = () => Response.json({ spendTxid: null })
  assert.equal(await ask(() => Response.json(row({})), unspent), null)
  for (const status of ['confirmed', 'unconfirmed']) assert.equal(await ask(() => Response.json(row({ spentIn: { txid: spentBy, status } })), unspent), spentBy)
  const down = () => new Response('Bad Gateway', { status: 502 })
  const refused: [() => Response, () => Response][] = [
    [down, unspent],
    [() => Response.json(row({})), down],
    [() => Response.json(row({})), () => Response.json({})],
    [() => Response.json(row({})), () => Response.json({ spendTxid: spentBy })],
    [() => Response.json(row({ spentIn: { txid: o.txid, vin: 0, status: 'Unknown UTXO' } })), unspent],
    [() => Response.json([]), unspent],
    [() => Response.json({}), unspent],
    [() => new Response('Not Found'), unspent],
    [() => Response.json(row({ error: 'x' })), unspent],
    [() => Response.json([{ utxo: { ...o, vout: 2 }, error: '' }]), unspent],
  ]
  for (const [i, [w, s]] of refused.entries()) await assert.rejects(ask(w, s), HolderUnknown, `case ${i}`)
})

// ── the routes ────────────────────────────────────────────────────────────────
type Row = Record<string, unknown>
let release: Row
let upload: Row
let copy: Row
let file: Buffer | null
let calls: { path: string; query: URLSearchParams; method: string; body: Row; headers: Headers }[]
let slotAnswer: object
let drafts: number
let linkSecs: number
let chain: Transaction[] | null
const ref = { path: `${releaseId}/1/${uploadId}.mp3`, bytes: 1000, seconds: 200, preview: [100, 299] }

/** A stand-in for the database, the storage server and the chain services, with only what these routes use. */
const fakeFetch = async (input: string, init: RequestInit = {}) => {
  const url = new URL(input)
  const method = init.method ?? 'GET'
  const body = (typeof init.body === 'string' ? JSON.parse(init.body) : {}) as Row
  calls.push({ path: url.pathname, query: url.searchParams, method, body, headers: new Headers(init.headers) })
  if (url.host !== 'db.test') {
    if (!chain) return new Response('', { status: 502 })
    if (url.pathname.endsWith('/txs/hex')) return Response.json((body.txids as string[]).map((t) => ({ txid: t, hex: chain!.find((x) => x.id('hex') === t)?.toHex() })))
    if (url.pathname.endsWith('/spend')) return Response.json({ spendTxid: null })
    const [utxo] = body.utxos as Outpoint[]
    const txid = await chainOf(...chain).spender(utxo)
    return Response.json([{ utxo, ...(txid ? { spentIn: { txid, vin: 0, status: 'confirmed' } } : {}), error: '' }])
  }
  const name = url.pathname.split('/').pop()!
  if (url.pathname.startsWith('/storage/')) {
    const link = (start: string) => `${url.pathname.replace('/storage/v1', '')}?token=x.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + linkSecs })).toString('base64url')}.y${start}`
    if (url.pathname.includes('/object/upload/sign/')) return Response.json({ url: link('') })
    if (url.pathname.includes('/object/sign/')) return Response.json({ signedURL: link('') })
    if (!file) return Response.json({ statusCode: '404' }, { status: 400 })
    const range = /bytes=(\d+)-(\d+)/.exec(new Headers(init.headers).get('range') ?? '')
    return range ? new Response(new Uint8Array(file.subarray(+range[1], +range[2] + 1)), { status: 206 }) : new Response(new Uint8Array(file))
  }
  if (url.pathname.includes('/rpc/')) return Response.json(name === 'bmx_upload_slot' ? slotAnswer : name === 'bmx_upload_sweep' ? [] : true)
  if (url.searchParams.get('select') === 'id') return Response.json(Array(drafts).fill({ id: releaseId }))
  const row = name === 'bmx_records' ? release : name === 'bmx_record_uploads' ? upload : copy
  const match = [...url.searchParams].every(([k, v]) => !v.startsWith('eq.') || String(row[k]) === v.slice(3))
  if (match && method === 'PATCH') Object.assign(row, body)
  return Response.json(match ? [{ ...row }] : [])
}

beforeEach(() => {
  calls = []
  slotAnswer = { ok: true }
  linkSecs = 60
  drafts = 0
  file = song(1000)
  chain = [mint]
  process.env.RECORD_SHOP_ON = '1'
  process.env.RECORD_SHOP_REVIEWERS = id(reviewer)
  release = { id: releaseId, kind: 'track', title: 'T', artist_name: 'A', artist_identity_key: id(artist), cover_url: 'https://x.com/c.png', tracks: null, run_size: 5, price_cents: 100, status: 'draft', audio_refs: null, revision: 0, review_note: null }
  upload = { id: uploadId, release_id: releaseId, artist_identity_key: id(artist), track_no: 1, path: ref.path, state: 'open' }
  copy = { release_id: releaseId, copy_no: 1, status: 'paid', outpoint: `${origin.txid}_${origin.vout}` }
})

type Handler = (r: Request, ctx: never) => Promise<Response>
const run = async (route: unknown, body: object | null, params: object = { releaseId }, headers: HeadersInit = {}) => {
  const real = globalThis.fetch
  const quiet = console.error
  globalThis.fetch = fakeFetch as never
  console.error = () => {}
  try {
    const r = await (route as Handler)(new Request('https://x.test', body ? { method: 'POST', body: JSON.stringify(body) } : { headers }), { params: Promise.resolve(params) } as never)
    const bytes = Buffer.from(await r.arrayBuffer())
    const json = r.headers.get('content-type')?.includes('json') ? (JSON.parse(bytes.toString()) as Row) : {}
    assert.ok(!bytes.includes('test-service-key'))
    return { status: r.status, json, bytes, headers: r.headers }
  } finally {
    globalThis.fetch = real
    console.error = quiet
  }
}
/** A signed body: `message` gets the timestamp. */
const signed = async (key: PrivateKey, protocolID: [2, string], message: (ts: number) => string, extra: object = {}, ts = Date.now()) => {
  const { signature } = await new ProtoWallet(key).createSignature({ protocolID, keyID: String(ts), counterparty: 'anyone', data: Utils.toArray(message(ts), 'utf8') })
  return { identityKey: id(key), ts, sig: Utils.toHex(signature), ...extra }
}
const asArtist = (message: (ts: number) => string, extra?: object, key = artist, ts?: number) => signed(key, ARTIST_AUTH_PROTOCOL, message, extra, ts)
const asReviewer = (message: (ts: number) => string, extra?: object, key = reviewer) => signed(key, REVIEWER_AUTH_PROTOCOL, message, extra)

test('every new route: 404 and no calls while the shop is off', async () => {
  delete process.env.RECORD_SHOP_ON
  for (const route of [slotRoute, confirmRoute, publishRoute, mineRoute, listRoute, reviewRoute, hearRoute, playRoute]) assert.equal((await run(route, {})).status, 404)
  assert.equal((await run(previewRoute, null, { releaseId, track: '1' })).status, 404)
  assert.equal(calls.length, 0)
})

test('drafts: an artist can only have so many', async () => {
  const draft = JSON.stringify({ kind: 'track', title: 'T', artistName: 'A', coverUrl: 'https://example.com/c.png', runSize: 10, priceCents: 500, owns_rights: true, suno_terms_ok: true })
  const ask = () => asArtist((ts) => `record-release:${ts}:${draft}`, { draft })
  drafts = MAX_DRAFTS - 1
  assert.equal((await run(createRoute, await ask())).status, 201)
  drafts = MAX_DRAFTS
  assert.equal((await run(createRoute, await ask())).status, 409)
})

test('upload link: signed by the artist, booked before it is handed out, never one that overwrites', async () => {
  const ask = () => asArtist((ts) => `record-audio-upload:${releaseId}:1:${ts}`, { n: 1 })
  const r = await run(slotRoute, await ask())
  assert.equal(r.status, 201)
  assert.match(String(r.json.url), new RegExp(`^https://db\\.test/storage/v1/object/upload/sign/bmusic-records/${releaseId}/1/${r.json.uploadId}\\.mp3\\?token=`))
  const slot = calls.find((x) => x.path.endsWith('bmx_upload_slot'))!
  assert.deepEqual([slot.body.p_artist, slot.body.p_bytes], [id(artist), MAX_AUDIO_BYTES])
  assert.equal(calls.some((x) => x.headers.has('x-upsert')), false)

  calls = []
  for (const bad of [{ ...(await ask()), n: 2 }, { ...(await ask()), identityKey: id(reviewer) }, await asArtist((ts) => `record-publish:${releaseId}:${ts}`, { n: 1 }), await asArtist((ts) => `record-audio-upload:${releaseId}:1:${ts}`, { n: 1 }, artist, Date.now() - 600_000)])
    assert.equal((await run(slotRoute, bad)).status, 401)
  for (const n of [0, 100, '1', 1.5, null]) assert.equal((await run(slotRoute, { ...(await ask()), n })).status, 400)
  assert.equal(calls.some((x) => x.path.includes('storage') || x.path.endsWith('bmx_upload_slot')), false)

  for (const [error, status] of [['no_draft', 404], ['artist_full', 409], ['shop_full', 503]] as const) {
    slotAnswer = { error }
    assert.equal((await run(slotRoute, await ask())).status, status)
  }
  assert.equal(calls.some((x) => x.path.includes('storage')), false)
  slotAnswer = { ok: true }
  linkSecs = 86_400 // a link that would outlive its own cleanup is not handed out
  assert.equal((await run(slotRoute, await ask())).status, 503)
})

test('confirm: checks the stored file itself', async () => {
  const ask = (extra: object = {}, key = artist) => asArtist((ts) => `record-audio-confirm:${releaseId}:1:${uploadId}:${ts}`, { n: 1, uploadId, ...extra }, key)
  const saved = () => calls.find((x) => x.path.endsWith('bmx_set_audio'))
  const ok = await run(confirmRoute, await ask())
  assert.deepEqual([ok.status, ok.json.seconds, ok.json.bytes], [200, 26, file!.length])
  assert.deepEqual([saved()!.body.p_id, saved()!.body.p_artist, saved()!.body.p_bytes], [uploadId, id(artist), file!.length])

  calls = []
  file = null
  assert.equal((await run(confirmRoute, await ask())).status, 409)
  assert.equal(upload.state, 'open')
  file = Buffer.alloc(MAX_AUDIO_BYTES + 1)
  assert.equal((await run(confirmRoute, await ask())).status, 409)
  assert.equal((await run(confirmRoute, await ask({}, reviewer))).status, 404) // signed, but not their upload
  file = Buffer.from('<html>not music</html>'.repeat(1000))
  assert.equal((await run(confirmRoute, await ask())).status, 422)
  assert.equal(upload.state, 'dead')
  file = song(1000)
  assert.equal((await run(confirmRoute, await ask())).status, 404) // that upload is finished
  assert.equal(saved(), undefined)
})

test('publish: needs every track, and only sends it for review', async () => {
  const ask = (key = artist) => asArtist((ts) => `record-publish:${releaseId}:${ts}`, {}, key)
  assert.equal((await run(publishRoute, await ask())).status, 409)
  release.audio_refs = { 1: ref }
  assert.equal((await run(publishRoute, await ask(reviewer))).status, 404)
  assert.equal(release.status, 'draft')
  assert.deepEqual((await run(publishRoute, await ask())).json, { releaseId, status: 'review' })
  assert.equal(release.status, 'review')
  assert.equal((await run(publishRoute, await ask())).status, 404)
})

test('review: only named reviewers, only the version they heard, and never two decisions', async () => {
  Object.assign(release, { status: 'review', revision: 3, audio_refs: { 1: ref } })
  const decide = (action: string, revision = 3, reason?: string, key = reviewer) =>
    asReviewer((ts) => `record-review:${releaseId}:${revision}:${action}:${ts}:${reason ?? ''}`, { action, revision, ...(reason ? { reason } : {}) }, key)
  assert.equal((await run(reviewRoute, await decide('approve', 3, undefined, artist))).status, 403)
  assert.equal((await run(reviewRoute, { ...(await decide('close')), action: 'approve' })).status, 401)
  assert.equal((await run(reviewRoute, { ...(await decide('reject', 3, 'too quiet')), reason: 'other' })).status, 401)
  assert.equal((await run(reviewRoute, await asArtist((ts) => `record-review:${releaseId}:3:approve:${ts}:`, { action: 'approve', revision: 3 }, reviewer))).status, 401)
  assert.equal((await run(reviewRoute, await decide('approve', 2))).status, 409)
  assert.equal((await run(reviewRoute, await decide('close'))).status, 409)
  assert.equal((await run(reviewRoute, await decide('reject'))).status, 400)
  assert.equal((await run(reviewRoute, await decide('toString'))).status, 400)
  assert.equal(release.status, 'review')

  const [x, y] = await Promise.all([run(reviewRoute, await decide('approve')), run(reviewRoute, await decide('reject', 3, 'too quiet'))])
  assert.deepEqual([x.status, y.status].sort(), [200, 409])
  Object.assign(release, { status: 'on_sale' })
  assert.equal((await run(reviewRoute, await decide('close'))).json.status, 'closed')
  assert.equal((await run(reviewRoute, await decide('remove', 3, 'rights complaint'))).json.status, 'removed')
  assert.equal((await run(reviewRoute, await decide('approve'))).status, 409)

  const note = await run(mineRoute, await asArtist((ts) => `record-mine:${ts}`))
  assert.deepEqual((note.json.releases as Row[]).map((r) => [r.status, r.note]), [['removed', 'rights complaint']])
  assert.ok(!JSON.stringify(note.json).includes('.mp3'))
})

test('review: hearing a track, and the waiting list', async () => {
  Object.assign(release, { status: 'review', revision: 1, audio_refs: { 1: ref } })
  const hear = (key = reviewer) => asReviewer((ts) => `record-review-audio:${releaseId}:1:${ts}`, { n: 1 }, key)
  const r = await run(hearRoute, await hear())
  assert.match(String(r.json.url), /^https:\/\/db\.test\/storage\/v1\/object\/sign\/bmusic-records\//)
  assert.equal(calls.find((x) => x.path.includes('/object/sign/'))!.body.expiresIn, 320)
  assert.equal((await run(hearRoute, await hear(artist))).status, 403)
  const list = (key = reviewer) => asReviewer((ts) => `record-review-list:review:${ts}`, { status: 'review' }, key)
  const l = await run(listRoute, await list())
  assert.deepEqual((l.json.releases as Row[]).map((x) => [x.id, x.revision]), [[releaseId, 1]])
  assert.ok(!JSON.stringify(l.json).includes('.mp3'))
  assert.equal((await run(listRoute, await list(artist))).status, 403)
  release.status = 'draft'
  assert.equal((await run(hearRoute, await hear())).status, 404)
})

test('play: whoever holds the copy now, and nobody when that can’t be checked', async () => {
  Object.assign(release, { status: 'on_sale', audio_refs: { 1: ref } })
  let nth = 0
  const play = async (key: PrivateKey, { n = 1, copyNo = 1, ts = Date.now(), says = '' } = {}) =>
    run(playRoute, { copy: copyNo, n, publicKey: id(key), ts, sig: Utils.toHex(key.sign(says || playMessage(releaseId, copyNo, n, ts), 'utf8').toDER() as number[]) })
  /** Each case gets its own mint, because answers are remembered for a minute. */
  const fresh = () => {
    const m = makeTx([{ ...coin, vout: ++nth }], [[envelope + lock(a), 1]])
    copy.outpoint = `${m.id('hex')}_0`
    return m
  }
  let m = fresh()
  chain = [m]
  const ok = await play(a)
  assert.equal(ok.status, 200)
  assert.deepEqual([ok.json.copy, ok.json.n, ok.json.seconds], [1, 1, 200])
  assert.equal((await play(b)).status, 403)
  assert.equal((await play(a, { ts: Date.now() - 600_000 })).status, 401)
  assert.equal((await play(a, { says: playMessage(releaseId, 2, 1, Date.now()) })).status, 401)
  assert.equal((await play(a, { n: 2 })).status, 404)
  assert.equal((await play(a, { copyNo: 2 })).status, 404)

  m = fresh()
  chain = [m, makeTx([at(m, 0)], [[lock(b), 1]])]
  assert.equal((await play(a)).status, 403) // sent on: the buyer stops, the new holder starts
  assert.equal((await play(b)).status, 200)

  m = fresh()
  chain = [m, makeTx([at(m, 0)], [['51', 1]])]
  assert.equal((await play(a)).status, 409)

  m = fresh()
  chain = null
  const down = await play(a)
  assert.deepEqual([down.status, /check who holds/.test(String(down.json.error))], [503, true])
  chain = [m]
  assert.equal((await play(a)).status, 200) // a failure isn’t remembered

  release.status = 'closed'
  assert.equal((await play(a)).status, 200)
  for (const status of ['removed', 'review', 'draft']) {
    release.status = status
    assert.equal((await play(a)).status, 404)
  }
  const lookups = calls.filter((x) => x.path.endsWith('bmx_record_copies'))
  assert.ok(lookups.length && lookups.every((x) => x.query.get('status') === 'in.(paid,delivered)'))
})

test('preview: only on sale, only the preview’s bytes', async () => {
  Object.assign(release, { audio_refs: { 1: ref } })
  const get = (track = '1', headers: HeadersInit = {}) => run(previewRoute, null, { releaseId, track }, headers)
  for (const status of ['draft', 'review', 'closed', 'removed']) {
    release.status = status
    assert.equal((await get()).status, 404)
  }
  release.status = 'on_sale'
  const all = await get()
  assert.deepEqual([all.status, all.headers.get('content-type'), all.headers.get('cache-control')], [200, 'audio/mpeg', 'public, max-age=600, s-maxage=600'])
  assert.deepEqual(all.bytes, file!.subarray(100, 300))
  const part = await get('1', { range: 'bytes=10-19' })
  assert.deepEqual([part.status, part.headers.get('content-range')], [206, 'bytes 10-19/200'])
  assert.deepEqual(part.bytes, file!.subarray(110, 120))
  assert.deepEqual((await get('1', { range: 'bytes=190-9999' })).bytes, file!.subarray(290, 300)) // can't read past the preview
  assert.equal((await get('1', { range: 'bytes=200-' })).status, 416)
  for (const t of ['2', '0', 'x', '1/..']) assert.equal((await get(t)).status, 404)
})
