# Record shop (bMusicX.com)

**Status, 21 Dec 2026: built, switched off, not live.** The migration has not been applied to any database.

The record shop sells albums and single tracks as limited runs. Each buyer gets a numbered copy, "copy N of M", which
goes into their own bWalletX. bMusicX.com and the record shops in Scam City both link to it.

## Buying a copy

1. The buyer picks a record. The page shows the price, the run size and how many copies are left.
2. The shop reserves the next number for 10 minutes and quotes the price in BSV.
3. The buyer approves one payment in bWalletX. That one transaction pays the artist, pays the shop, and puts
   "copy 12 of 1000" in the buyer's wallet.
4. The shop checks the payment against its stored quote, sends it to the network and marks the copy as paid.

If the buyer doesn't pay in time, the number goes to the next person.

## Releasing a limited run

1. The artist connects their wallet and fills in the title, artist name, cover, price, run size (1 to 10,000) and, for
   an album, the track list.
2. They confirm two things: they hold the rights to the music, and, for music made with Suno, that their Suno plan
   lets them sell it.
3. They sign to save a draft, then sign again to put it on sale. The run size can't change after that, because it is
   written into every copy.

**95% goes to the artist, 5% to the shop.** Both are paid inside the buyer's transaction, so the shop never holds the
artist's money. The shop's share rounds down, so the artist never gets less than 95%. The buyer also pays the network
fee and the 1 sat that carries the copy.

Payment is in BSV for now. Cards come later.

## What is on chain and what isn't

| On chain, public | Off chain, private |
|---|---|
| The copy: title, artist, copy number, run size, cover link, track titles | The full audio (**never** inscribed) |
| The payments to the artist and the shop | Who bought which copy, quotes, the artist's payout details |

## For developers

Everything is off unless the server has `RECORD_SHOP_ON=1`; otherwise every route answers 404. It also uses the existing
`BMUSIC_SERVER_WIF`, `BMUSIC_KEYSTORE_SECRET` and Supabase settings.

| Route | What it does |
|---|---|
| `GET /api/records` | Records on sale |
| `POST /api/records/quote` | Reserves a copy: `{ releaseId, identityKey, ts, sig }` |
| `POST /api/records/settle` | Checks and sends the payment: `{ quoteId, rawTx }` |
| `POST /api/records/releases` | Saves an artist's draft: `{ identityKey, ts, sig, draft }` |
| `POST /api/records/releases/<id>/publish` | Puts the draft on sale: `{ identityKey, ts, sig }` |

The exact message to sign is in the comment above each route.

In the buyer's wallet, after the quote:

```ts
const c = quote.copyOutput
const { publicKey } = await wallet.getPublicKey({ protocolID: c.protocolID, keyID: c.keyID, counterparty: c.counterparty, forSelf: true })
const p2pkh = new P2PKH().lock(PublicKey.fromString(publicKey).toAddress()).toHex()
const { tx, txid } = await wallet.createAction({
  description: quote.label,
  outputs: [
    ...quote.outputs.map((o) => ({ lockingScript: o.lockingScript, satoshis: o.satoshis, outputDescription: o.role })),
    { lockingScript: c.scriptPrefix + p2pkh, satoshis: c.satoshis, outputDescription: quote.label, basket: c.basket, tags: c.tags, customInstructions: c.customInstructions },
  ],
  options: { noSend: true },
})
const rawTx = Transaction.fromAtomicBEEF(tx).toHex() // POST { quoteId, rawTx } to /settle, then createAction({ options: { sendWith: [txid] } })
```

This snippet has not been run against a real wallet yet.

**Protections.** Bodies are size-capped and every field is checked. Quotes are signed, so nobody can use up another
buyer's limits. A buyer key can ask for 10 quotes in 10 minutes and hold 3 unpaid copies; a network address can hold 20,
because keys are free to make. Addresses are stored only as keyed hashes. A transaction can pay for one copy only.
Settle can be called twice: the same transaction gets the same answer. After an error, send the same transaction again.

**Copy states.** `reserved` (10 minutes), `settling` (being sent), `paid`, `delivered` (not used yet), `expired`. A copy
left in `settling` means the server stopped part way. Its number is never handed out again by itself; calling settle
again finishes it.

Tests: `bun test lib/bmusic/records.test.ts`

## Before this goes live

- One real mint and one real send-on, to confirm how the wallet's `id:` tag is set.
- Apply the migration.
- Artist audio upload, and full playback for people who own a copy. Nothing is sold before both exist.
- A review step for new releases, and a way to take one down.
- Card payments come later.
