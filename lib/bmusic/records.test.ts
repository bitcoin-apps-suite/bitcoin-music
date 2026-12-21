// Run: bun test lib/bmusic/records.test.ts  (node:test API; no real keys, database or network)
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { P2PKH, PrivateKey, ProtoWallet, PublicKey, Script, Transaction, Utils } from '@bsv/sdk'
import { checkSale, cleanDraft, cleanText, cleanUrl, COPY_CONTENT_TYPE, copyInscription, copyOutput, isIdentityKey, parseTx, saleOutputs, shopFee, type RecordRelease } from './records'
import { BRC29, parseInscription } from './server'
import { networkOf, readJson } from './record-shop'
import { POST as settle } from '@/app/api/records/settle/route'
import { POST as quote } from '@/app/api/records/quote/route'
import { POST as create } from '@/app/api/records/releases/route'
import { POST as publish } from '@/app/api/records/releases/[releaseId]/publish/route'
import { GET as catalogue, OPTIONS } from '@/app/api/records/route'

process.env.BMUSIC_SERVER_WIF = PrivateKey.fromRandom().toWif()
process.env.BMUSIC_KEYSTORE_SECRET = '0'.repeat(64)
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://db.test'
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test'

const artistKey = PrivateKey.fromRandom()
const buyerKey = PrivateKey.fromRandom()
const buyer = buyerKey.toPublicKey().toString()
const release: RecordRelease = {
  id: '11111111-2222-4333-8444-555555555555', kind: 'album', title: 'Neon Nights', artist_name: 'DJ Test', artist_identity_key: artistKey.toPublicKey().toString(),
  artist_payout_script: null, cover_url: 'https://example.com/c.webp', tracks: [{ n: 1, title: 'One' }, { n: 2, title: 'Two', seconds: 90 }], run_size: 1000, price_cents: 500,
}
const quoteId = 'ab'.repeat(16)
const toBuyer = new P2PKH().lock(buyerKey.toAddress()).toHex()

/** A finished sale transaction; `edit` changes its outputs first. */
async function sale(edit: (outs: { hex: string; sats: number }[]) => void = () => {}) {
  const inscription = copyInscription(release, 7)
  const { outputs } = await saleOutputs(release, 7, 100_000, buyer, quoteId)
  const outs = [...outputs.map((o) => ({ hex: o.lockingScript, sats: o.satoshis })), { hex: copyOutput(release, inscription, quoteId).scriptPrefix + toBuyer, sats: 1 }]
  edit(outs)
  const tx = new Transaction()
  tx.addInput({ sourceTXID: 'cd'.repeat(32), sourceOutputIndex: 0, unlockingScript: Script.fromHex('51') as never, sequence: 0xffffffff })
  for (const o of outs) tx.addOutput({ lockingScript: Script.fromHex(o.hex) as never, satoshis: o.sats })
  return { tx, outputs, inscription }
}

test('fee: adds up, whole sats, artist gets at least 95%', () => {
  assert.deepEqual(shopFee(1), { artist: 1, shop: 0 })
  assert.deepEqual(shopFee(19), { artist: 19, shop: 0 })
  assert.deepEqual(shopFee(20), { artist: 19, shop: 1 })
  assert.deepEqual(shopFee(100_000), { artist: 95_000, shop: 5_000 })
  for (const n of [1, 2, 21, 39, 999, 12_345_679, 21_000_000 * 1e8 / 20]) {
    const { artist, shop } = shopFee(n)
    assert.equal(artist + shop, n)
    assert.ok(artist * 100 >= n * 95 && Number.isInteger(artist) && Number.isInteger(shop))
  }
  for (const bad of [0, -5, 1.5, NaN, Infinity]) assert.throws(() => shopFee(bad))
})

test('inscription: shape, bounds, and it reads back as a 1Sat inscription', () => {
  const json = copyInscription(release, 7)
  assert.deepEqual(JSON.parse(json), {
    bmusic: 'copy', v: 1, kind: 'album', releaseId: release.id, title: 'Neon Nights', artist: 'DJ Test', copy: 7, runSize: 1000, cover: release.cover_url, tracks: release.tracks,
  })
  assert.equal('tracks' in JSON.parse(copyInscription({ ...release, kind: 'track', tracks: null }, 1)), false)
  assert.throws(() => copyInscription(release, 0))
  assert.throws(() => copyInscription(release, 1001))
  const read = parseInscription(Script.fromHex(copyOutput(release, json, quoteId).scriptPrefix + toBuyer))
  assert.equal(read?.contentType, COPY_CONTENT_TYPE)
  assert.equal(Utils.toUTF8(read!.content), json)
})

test('outputs: 95/5, and only the artist’s wallet and the shop’s own key can spend them', async () => {
  const { outputs, derivation, serverIdentityKey } = await saleOutputs(release, 7, 100_000, buyer, quoteId)
  assert.deepEqual(outputs.map((o) => [o.role, o.satoshis]), [['artist', 95_000], ['bmusic', 5_000]])
  const prefix = Utils.toBase64(Utils.toArray(`bmusic-record:${release.id}`, 'utf8'))
  const suffix = Utils.toBase64(Utils.toArray('7', 'utf8'))
  const mine = await new ProtoWallet(artistKey).getPublicKey({ protocolID: BRC29, keyID: `${prefix} ${suffix}`, counterparty: serverIdentityKey, forSelf: true })
  assert.equal(outputs[0].lockingScript, new P2PKH().lock(PublicKey.fromString(mine.publicKey).toAddress()).toHex())
  assert.equal(derivation.senderIdentityKey, buyer)
  assert.equal((await saleOutputs(release, 7, 10, buyer, quoteId)).outputs.length, 1) // no 0-sat shop output
})

test('checkSale: accepts the quoted transaction, refuses every short or altered one', async () => {
  const good = await sale()
  assert.deepEqual(checkSale(good.tx, good), { vout: 2 })
  const refused = async (edit: Parameters<typeof sale>[0], why: RegExp) => {
    const s = await sale(edit)
    const r = checkSale(s.tx, s)
    assert.ok('error' in r && why.test(r.error), JSON.stringify(r))
  }
  await refused((o) => { o[0].sats -= 1 }, /artist/)
  await refused((o) => { o[1].sats -= 1 }, /bmusic/)
  await refused((o) => { o[0].hex = toBuyer }, /artist/)
  await refused((o) => { o.pop() }, /missing/)
  await refused((o) => { o[2].hex = toBuyer }, /missing/)
  await refused((o) => { o[2].hex = copyOutput(release, copyInscription(release, 8), quoteId).scriptPrefix + toBuyer }, /missing/)
  await refused((o) => { o.push({ ...o[2] }) }, /once/)
  await refused((o) => { o[2].sats = 2 }, /1-sat/)
  await refused((o) => { o[2].hex = o[2].hex.replace(toBuyer, '51') }, /1-sat/)
})

test('parseTx: takes a real transaction, refuses junk quickly', async () => {
  const { tx } = await sale()
  assert.equal(parseTx(tx.toHex())?.id('hex'), tx.id('hex'))
  const started = Date.now()
  for (const bad of ['', 'zz', 'abc', 7, null, tx.toHex() + '00', tx.toHex().slice(0, -2), '01000000ffffffffffffffff1f00', '01000000feffffffff', '010000000100', 'ab'.repeat(200_001)])
    assert.equal(parseTx(bad), null)
  assert.ok(Date.now() - started < 1000)
})

test('inputs: text, links, keys, drafts, body size, IPv6 blocks', async () => {
  assert.equal(cleanText('  Café 🎵 ', 20), 'Café 🎵')
  for (const bad of ['', ' ', 'a\nb', 'a\u0000', 'evil\u202Egpj', 'x'.repeat(21), 5, null]) assert.equal(cleanText(bad, 20), null)
  assert.equal(cleanUrl('https://cdn.example.com/a.webp'), 'https://cdn.example.com/a.webp')
  for (const bad of ['http://example.com/a', 'javascript:alert(1)', 'https://u:p@example.com', 'https://127.0.0.1/a', 'https://[::1]/a', 'https://localhost/a', 'https://a.internal/', 'https://example.com:8443/', `https://example.com/${'a'.repeat(500)}`])
    assert.equal(cleanUrl(bad), null)
  assert.equal(isIdentityKey(buyer), true)
  for (const bad of ['02' + 'f'.repeat(64), '04' + 'a'.repeat(64), buyer + '00', null]) assert.equal(isIdentityKey(bad), false)

  const draft = { kind: 'album', title: 'T', artistName: 'A', coverUrl: 'https://example.com/c.png', runSize: 1000, priceCents: 500, tracks: [{ title: 'One' }], owns_rights: true, suno_terms_ok: true }
  const ok = cleanDraft({ ...draft, status: 'on_sale', audio_refs: 'x' })
  assert.ok('row' in ok && ok.row.run_size === 1000 && !('status' in ok.row) && !('audio_refs' in ok.row))
  for (const bad of [{ kind: 'ep' }, { runSize: 0 }, { runSize: 10_001 }, { runSize: '10' }, { priceCents: 1.5 }, { tracks: [] }, { tracks: [null] }, { tracks: undefined }, { owns_rights: 'true' }, { suno_terms_ok: false }, { payoutAddress: '1BadAddress' }, { payoutAddress: '1'.repeat(30) }])
    assert.ok('error' in cleanDraft({ ...draft, ...bad }), JSON.stringify(bad))

  const post = (body: string) => new Request('https://x.test', { method: 'POST', body })
  assert.deepEqual(await readJson(post('{"a":1}'), 100), { a: 1 })
  for (const bad of ['[]', 'null', '{', `{"a":"${'x'.repeat(200)}"}`]) assert.equal(await readJson(post(bad), 100), null)
  assert.equal(networkOf('2001:db8::1'), networkOf('2001:db8:0:0:9:9:9:9'))
  assert.notEqual(networkOf('2001:db8:0:1::1'), networkOf('2001:db8:0:2::1'))
  assert.equal(networkOf('1.2.3.4'), '1.2.3.4')
})

test('routes: 404 while the switch is off', async () => {
  const realFetch = globalThis.fetch
  globalThis.fetch = (async () => assert.fail('nothing may be called while the shop is off')) as never
  try {
    for (const v of [undefined, '0', 'true']) {
      if (v === undefined) delete process.env.RECORD_SHOP_ON
      else process.env.RECORD_SHOP_ON = v
      const req = () => new Request('https://x.test', { method: 'POST', body: '{}' })
      const all = [catalogue(req()), OPTIONS(req()), quote(req()), settle(req()), create(req()), publish(req(), { params: Promise.resolve({ releaseId: release.id }) })]
      for (const r of await Promise.all(all)) assert.equal(r.status, 404)
    }
  } finally {
    globalThis.fetch = realFetch
  }
})

test('settle: pays once, can be called twice, and gives the number back when the network refuses', async () => {
  const s = await sale()
  const txid = s.tx.id('hex')
  const row: Record<string, unknown> = {
    release_id: release.id, copy_no: 7, quote_id: quoteId, buyer_identity_key: buyer, status: 'reserved', reserved_until: new Date(Date.now() + 60_000).toISOString(),
    outputs: s.outputs, inscription: s.inscription, txid: null, outpoint: null,
  }
  let releaseStatus = 'on_sale'
  let accepts = false
  let broadcasts = 0
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const url = new URL(input)
    if (url.host === 'db.test') {
      if (url.pathname.endsWith('/rpc/bmx_rate_hit')) return Response.json(true)
      if (url.pathname.endsWith('/bmx_records')) return Response.json([{ status: releaseStatus }])
      const match = [...url.searchParams].every(([k, v]) => !v.startsWith('eq.') || String(row[k]) === v.slice(3))
      if (match && init?.method === 'PATCH') Object.assign(row, JSON.parse(String(init.body)))
      return Response.json(match ? [{ ...row }] : [])
    }
    if (init?.method === 'POST') {
      broadcasts++
      // what a double spend looks like: broadcastStrict() reads "already" as success, so settle must not trust it
      return accepts ? Response.json({ txStatus: 'SEEN_ON_NETWORK' }) : Response.json({ detail: 'input already spent' }, { status: 461 })
    }
    return accepts ? Response.json({ txStatus: 'SEEN_ON_NETWORK' }) : Response.json({}, { status: 404 })
  }) as never
  process.env.RECORD_SHOP_ON = '1'
  const call = async (tx: Transaction) => {
    const r = await settle(new Request('https://x.test', { method: 'POST', body: JSON.stringify({ quoteId, rawTx: tx.toHex() }) }))
    return { status: r.status, body: (await r.json()) as Record<string, unknown> }
  }
  try {
    assert.equal((await call((await sale((o) => { o[0].sats -= 1 })).tx)).status, 402)
    assert.equal(broadcasts, 0) // a short payment is never broadcast

    releaseStatus = 'removed'
    assert.equal((await call(s.tx)).status, 410)
    assert.equal(broadcasts, 0) // a removed record's payment is never sent
    releaseStatus = 'on_sale'

    assert.equal((await call(s.tx)).status, 502)
    assert.equal(row.status, 'reserved')

    accepts = true
    const first = await call(s.tx)
    assert.equal(first.status, 200)
    assert.deepEqual(first.body, { txid, outpoint: `${txid}_2`, releaseId: release.id, copy: 7, status: 'paid' })
    const sent = broadcasts
    assert.deepEqual(await call(s.tx), first)
    assert.equal(broadcasts, sent)
    assert.equal((await call((await sale((o) => { o[0].sats += 1 })).tx)).status, 409)

    Object.assign(row, { status: 'settling' }) // the server stopped between broadcasting and recording it
    assert.equal((await call(s.tx)).status, 200)
    assert.equal(row.status, 'paid')

    accepts = false
    Object.assign(row, { status: 'reserved', txid: null, reserved_until: new Date(Date.now() - 1000).toISOString() })
    assert.equal((await call(s.tx)).status, 410)
  } finally {
    globalThis.fetch = realFetch
    delete process.env.RECORD_SHOP_ON
  }
})
