// Run: bun test lib/bmusic/record-client.test.ts  (node:test API; a pretend wallet, database and chain; nothing is sent)
// The browser code calls the real route handlers here, so a changed message or field on either side fails.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { P2PKH, PrivateKey, ProtoWallet, Transaction, UnlockingScript } from '@bsv/sdk'
import * as client from './record-client'
import { COPY_BASKET, COPY_PROTOCOL } from './record-copy'
import { GET as list } from '@/app/api/records/route'
import { GET as one } from '@/app/api/records/[releaseId]/route'
import { POST as play } from '@/app/api/records/[releaseId]/play/route'
import { POST as quote } from '@/app/api/records/quote/route'
import { POST as settle } from '@/app/api/records/settle/route'
import { POST as create } from '@/app/api/records/releases/route'
import { POST as mine } from '@/app/api/records/releases/mine/route'
import { POST as slot } from '@/app/api/records/releases/[releaseId]/audio/route'
import { POST as confirm } from '@/app/api/records/releases/[releaseId]/audio/confirm/route'
import { POST as publish } from '@/app/api/records/releases/[releaseId]/publish/route'
import { POST as review } from '@/app/api/records/review/route'
import { POST as decide } from '@/app/api/records/review/[releaseId]/route'
import { POST as hear } from '@/app/api/records/review/[releaseId]/audio/route'

const ID = '11111111-2222-4333-8444-555555555555'
const UPLOAD = '99999999-2222-4333-8444-555555555555'
type Row = Record<string, unknown>

// ── a wallet with one coin and one basket ─────────────────────────────────────
const key = PrivateKey.fromRandom()
const me = key.toPublicKey().toString()
const proto = new ProtoWallet(key)
const basket: { lockingScript: string; customInstructions: string; txid: string }[] = []
const sentWith: string[] = []
const wallet = {
  getPublicKey: (a: never) => proto.getPublicKey(a),
  createSignature: (a: never) => proto.createSignature(a),
  createAction: async (a: { outputs?: { lockingScript: string; satoshis: number; basket?: string; customInstructions?: string }[]; options?: { noSend?: boolean; sendWith?: string[] } }) => {
    if (a.options?.sendWith) {
      sentWith.push(...a.options.sendWith)
      return {}
    }
    assert.equal(a.options?.noSend, true) // the shop sends it, so an expired quote costs nothing
    const coin = new Transaction(1, [], [{ lockingScript: new P2PKH().lock(key.toAddress()), satoshis: 1e8 }])
    const tx = new Transaction(1, [{ sourceTransaction: coin, sourceOutputIndex: 0, unlockingScript: UnlockingScript.fromHex('51'), sequence: 0xffffffff }], [])
    for (const o of a.outputs!) tx.addOutput({ lockingScript: UnlockingScript.fromHex(o.lockingScript) as never, satoshis: o.satoshis })
    for (const o of a.outputs!) if (o.basket === COPY_BASKET) basket.push({ lockingScript: o.lockingScript, customInstructions: o.customInstructions!, txid: tx.id('hex') })
    return { txid: tx.id('hex'), tx: tx.toAtomicBEEF(true) }
  },
  listOutputs: async (a: { basket: string }) => ({ totalOutputs: basket.length, outputs: a.basket === COPY_BASKET ? basket.map((o) => ({ ...o, outpoint: `${o.txid}.0`, satoshis: 1, spendable: true })) : [] }),
}
const signer: client.Signer = { wallet: wallet as never, identityKey: me }

// ── the shop's own routes, over a pretend database ────────────────────────────
const release: Row = {
  id: ID, kind: 'album', title: 'Neon Nights', artist_name: 'DJ Test', artist_identity_key: me, artist_payout_script: null, cover_url: 'https://example.com/c.webp',
  tracks: [{ n: 1, title: 'One' }, { n: 2, title: 'Two' }], audio_refs: { 1: { path: 'p', bytes: 1, seconds: 200, preview: [0, 1] } },
  run_size: 100, price_cents: 500, status: 'on_sale', revision: 2, review_note: null, submitted_at: null, created_at: '2026-01-01T00:00:00Z',
}
const sold: Row = {}
const routes: [RegExp, unknown][] = [
  [/^$/, list], [/^\/quote$/, quote], [/^\/settle$/, settle], [/^\/releases$/, create], [/^\/releases\/mine$/, mine],
  [/^\/releases\/([^/]+)\/audio$/, slot], [/^\/releases\/([^/]+)\/audio\/confirm$/, confirm], [/^\/releases\/([^/]+)\/publish$/, publish],
  [/^\/review$/, review], [/^\/review\/([^/]+)$/, decide], [/^\/review\/([^/]+)\/audio$/, hear], [/^\/([^/]+)\/play$/, play], [/^\/([^/]+)$/, one],
]
const answered: number[] = []
const fakeFetch = async (input: string, init: RequestInit = {}): Promise<Response> => {
  if (input.startsWith('/api/records')) {
    const path = input.slice('/api/records'.length)
    const [pattern, route] = routes.find(([p]) => p.test(path))!
    const r = await (route as (r: Request, c: object) => Promise<Response>)(new Request('https://x.test' + input, init), { params: Promise.resolve({ releaseId: pattern.exec(path)![1] }) })
    answered.push(r.status)
    return r
  }
  const url = new URL(input)
  const body = (typeof init.body === 'string' && init.body.startsWith('{') ? JSON.parse(init.body) : {}) as Row
  if (url.host !== 'db.test') {
    if (url.pathname.endsWith('/exchangerate')) return Response.json({ rate: 20 })
    if (url.pathname.endsWith('/spend')) return Response.json({ spendTxid: null })
    if (url.pathname.endsWith('/txs/hex')) return Response.json((body.txids as string[]).map((txid) => ({ txid, hex: sold.raw })))
    if (body.utxos) return Response.json([{ utxo: (body.utxos as object[])[0], error: '' }])
    return Response.json({ txStatus: 'SEEN_ON_NETWORK' })
  }
  if (url.pathname.startsWith('/storage/')) {
    const token = `x.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 60 })).toString('base64url')}.y`
    const link = `${url.pathname.replace('/storage/v1', '')}?token=${token}`
    return Response.json({ url: link, signedURL: link })
  }
  const name = url.pathname.split('/').pop()!
  if (name === 'bmx_reserve_copy') {
    Object.assign(sold, { release_id: ID, copy_no: 7, quote_id: body.p_quote, status: 'reserved', reserved_until: new Date(Date.now() + 600_000).toISOString(), txid: null, outpoint: null })
    return Response.json({ copy_no: 7, reserved_until: sold.reserved_until })
  }
  if (url.pathname.includes('/rpc/')) return Response.json(name === 'bmx_upload_slot' ? { ok: true } : name === 'bmx_upload_sweep' ? [] : true)
  if (name === 'bmx_records_public') return Response.json([{ ...release, copies_left: 93 }])
  if (name === 'bmx_record_uploads') return Response.json([])
  if (init.method === 'POST') return new Response('')
  if (url.searchParams.get('select') === 'id') return Response.json([])
  const row = name === 'bmx_records' ? release : sold
  const match = [...url.searchParams].every(([k, v]) => !v.startsWith('eq.') || String(row[k]) === v.slice(3))
  if (match && init.method === 'PATCH') Object.assign(row, body)
  return Response.json(match ? [{ ...row }] : [])
}

const real = globalThis.fetch
before(() => {
  Object.assign(process.env, {
    RECORD_SHOP_ON: '1', RECORD_SHOP_REVIEWERS: me, BMUSIC_SERVER_WIF: PrivateKey.fromRandom().toWif(), BMUSIC_KEYSTORE_SECRET: '0'.repeat(64),
    NEXT_PUBLIC_SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'test',
  })
  const kept = new Map<string, string>()
  Object.assign(globalThis, {
    fetch: fakeFetch,
    localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) },
  })
})
after(() => {
  globalThis.fetch = real
  delete process.env.RECORD_SHOP_ON
  delete process.env.RECORD_SHOP_REVIEWERS
})
const status = (n: number) => (e: unknown) => e instanceof client.ShopError && e.status === n

test('browse, buy, find the copy in the wallet, play it', async () => {
  assert.equal((await client.catalogue())[0].copiesLeft, 93)
  const record = await client.oneRecord(ID)
  assert.deepEqual([record.status, record.copiesLeft, record.tracks.map((t) => t.seconds)], ['on_sale', 93, [200, null]])

  let p = await client.reserve(signer, record)
  assert.deepEqual([p.quote.label, p.quote.satoshis, p.quote.outputs.map((o) => o.satoshis)], ['copy 7 of 100', 25_000_000, [23_750_000, 1_250_000]])
  assert.deepEqual(p.quote.copyOutput.protocolID, COPY_PROTOCOL)
  p = await client.makePayment(signer.wallet, p)
  assert.deepEqual(client.purchases.get(ID), p) // kept before it is sent
  p = await client.settle(p)
  assert.equal(client.purchases.get(ID)?.paid, true)
  await client.settle(p) // sending it twice is fine
  await client.finish(signer.wallet, p)
  assert.deepEqual([sentWith, client.purchases.get(ID)], [[p.txid], null])

  sold.raw = p.rawTx
  const [copy, ...rest] = await client.copiesIn(signer.wallet)
  assert.equal(rest.length, 0)
  assert.deepEqual([copy.releaseId, copy.copy, copy.runSize, copy.tracks.map((t) => t.title)], [ID, 7, 100, ['One', 'Two']])
  assert.deepEqual(client.boughtCopy(p, record).key, copy.key)
  assert.equal((await client.playLink(signer.wallet, copy, 1)).seconds, 200)
  await assert.rejects(client.playLink(signer.wallet, copy, 2), status(404)) // no audio on that one
})

test('one record: closed is shown without stock, drafts and removals are not', async () => {
  release.status = 'closed'
  assert.deepEqual([(await client.oneRecord(ID)).status, (await client.oneRecord(ID)).copiesLeft], ['closed', 0])
  for (const s of ['draft', 'review', 'removed']) {
    release.status = s
    await assert.rejects(client.oneRecord(ID), status(404))
  }
  release.status = 'on_sale'
  await assert.rejects(client.oneRecord('nope'), status(404))
  assert.ok(!/identity|payout|path|note/i.test(JSON.stringify(await client.oneRecord(ID))))
  delete process.env.RECORD_SHOP_ON
  await assert.rejects(client.oneRecord(ID), status(404))
  process.env.RECORD_SHOP_ON = '1'
})

test('artists and reviewers: the routes accept what the pages sign', async () => {
  const draft: client.Draft = { kind: 'track', title: 'Té “1”', artistName: 'A', coverUrl: 'https://example.com/c.png', runSize: 10, priceCents: 500, payoutAddress: key.toAddress(), owns_rights: true, suno_terms_ok: true }
  assert.match((await client.saveDraft(signer, draft)).releaseId, /^[0-9a-f-]{36}$/)
  assert.equal((await client.myReleases(signer))[0].id, ID)

  release.status = 'draft'
  assert.equal((await client.uploadSlot(signer, ID, 1)).n, 1)
  await assert.rejects(client.confirmUpload(signer, ID, 1, UPLOAD), status(404)) // signed correctly; there is no such upload
  await assert.rejects(client.sendForReview(signer, ID), status(409)) // track 2 has no audio

  release.status = 'review'
  assert.equal((await client.reviewList(signer, 'review'))[0].revision, 2)
  assert.equal((await client.reviewLink(signer, ID, 1)).seconds, 200)
  assert.equal((await client.decide(signer, { id: ID, revision: 2 }, 'approve')).status, 'on_sale')
  assert.equal((await client.decide(signer, { id: ID, revision: 2 }, 'remove', 'Rights claim: café')).status, 'removed')
  assert.ok(!answered.includes(401))
})

test('copies: anything odd in the basket is skipped', async () => {
  const good = basket[0]
  assert.ok(client.readCopy(good.lockingScript, good.customInstructions))
  const other = new P2PKH().lock(key.toAddress()).toHex()
  for (const [script, custom] of [[other, good.customInstructions], [good.lockingScript, '{}'], [good.lockingScript, 'x'], ['zz', '{}'], ['', '']])
    assert.equal(client.readCopy(script, custom), null)
})

test('messages: a no in the wallet, and the shop’s own words', () => {
  assert.equal(client.say(new Error('Permission denied')), 'Cancelled in your wallet.')
  assert.equal(client.say(new client.ShopError(409, 'no copies are free right now')), 'No copies are free right now.')
  assert.match(client.say(new client.ShopError(401, 'bad signature')), /clock/)
})
