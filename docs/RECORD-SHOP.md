# Record shop (bMusicX.com)

**Status, 21 Dec 2026: built, switched off, not live.** The first tables are in the production database, empty. The audio
and review migration (`20261221_bmusic_record_audio.sql`) and the storage bucket (`20261221b_bmusic_record_bucket.sql`)
have not been applied yet.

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
3. They sign to save a draft, then upload an MP3 for every track (up to 20 MB each). The shop checks each file really is
   an MP3 and measures its length. A track's file can be swapped while the release is a draft.
4. They sign to send it for review. From here nothing in it can change: not the audio, the titles or the run size.
5. A reviewer listens and either puts it on sale or sends it back with a short reason. The artist can fix it and send it
   again.

A draft nobody touches for 14 days is deleted, with its audio.

## Reviewing

Reviewers are the wallets named in `RECORD_SHOP_REVIEWERS`. If it's empty, nobody can review and nothing goes on sale.

| Decision | From | To | What happens |
|---|---|---|---|
| approve | in review | on sale | Copies can be bought |
| reject | in review | draft | The artist sees the reason and can change it |
| close | on sale | closed | No more sales. Owners keep playing |
| remove | in review, on sale, closed | removed | No sales and no playback, for example after a rights complaint. Final |

Each submission has a revision number, and a decision names it, so a reviewer can't approve a version they haven't heard.
If two reviewers decide at once, the first one counts.

## Listening

- **Anyone** can hear 30 seconds of each track of a record on sale (never more than half the track).
- **Whoever holds a copy now** can play the full tracks. If a copy is sent on, the new holder can play it and the old one
  can't. The shop follows the copy on the public chain, and the holder's wallet signs with the key the copy is locked to.
- If the chain services don't answer, playback waits: nobody is let in on a guess.

**95% goes to the artist, 5% to the shop.** Both are paid inside the buyer's transaction, so the shop never holds the
artist's money. The shop's share rounds down, so the artist never gets less than 95%. The buyer also pays the network
fee and the 1 sat that carries the copy.

Payment is in BSV for now. Cards come later.

## What is on chain and what isn't

| On chain, public | Off chain, private |
|---|---|
| The copy: title, artist, copy number, run size, cover link, track titles | The full audio (**never** inscribed) |
| The payments to the artist and the shop, and who a copy is sent on to | Who bought which copy, quotes, the artist's payout details |

## Pages

| Page | What it's for |
|---|---|
| `/records` | Records on sale |
| `/records/<id>` | One record: previews, buying a copy, and full playback for a wallet that holds one |
| `/records/mine` | The copies in the connected wallet, and the artist's own releases with any reviewer's note |
| `/records/new` | Releasing a record: details, one MP3 per track, then review. A draft can be left and picked up again |
| `/records/review` | The reviewers' queue. A wallet that isn't a reviewer sees its own identity key to copy |

The site's existing "Connect bWalletX" is the sign-in. The wallet asks before each signed step, so the pages only sign
when someone presses a button. A payment in progress is kept in the browser until the shop confirms it, so a reload or a
dropped connection sends the same transaction again instead of paying twice. The form asks artists for a BSV address,
because the shop has no other way yet to tell an artist about a payment to a key derived for them.

Pages are in `app/records` and `components/bmx/records`; the wallet and API calls are in `lib/bmusic/record-client.ts`.

## For developers

Every page and route is off unless the server has `RECORD_SHOP_ON=1`; otherwise they answer 404. Nothing else on the site
links to the pages yet. It also uses the existing
`BMUSIC_SERVER_WIF`, `BMUSIC_KEYSTORE_SECRET` and Supabase settings. Reviewers' identity keys go in
`RECORD_SHOP_REVIEWERS`, separated by commas.

| Route | What it does |
|---|---|
| `GET /api/records` | Records on sale |
| `GET /api/records/<id>` | One record, on sale or closed |
| `POST /api/records/quote` | Reserves a copy: `{ releaseId, identityKey, ts, sig }` |
| `POST /api/records/settle` | Checks and sends the payment: `{ quoteId, rawTx }` |
| `POST /api/records/releases` | Saves an artist's draft: `{ identityKey, ts, sig, draft }` |
| `POST /api/records/releases/mine` | The artist's own releases and any reviewer's reason: `{ identityKey, ts, sig }` |
| `POST /api/records/releases/<id>/audio` | An upload link for one track: `{ identityKey, ts, sig, n }` |
| `POST /api/records/releases/<id>/audio/confirm` | Checks the uploaded file: `{ identityKey, ts, sig, n, uploadId }` |
| `POST /api/records/releases/<id>/publish` | Sends the draft for review: `{ identityKey, ts, sig }` |
| `POST /api/records/review` | Releases by status, for reviewers: `{ identityKey, ts, sig, status }` |
| `POST /api/records/review/<id>/audio` | A link for a reviewer to hear a track: `{ identityKey, ts, sig, n }` |
| `POST /api/records/review/<id>` | A reviewer's decision: `{ identityKey, ts, sig, action, revision, reason? }` |
| `POST /api/records/<id>/play` | A link to a full track, for the copy's holder: `{ copy, n, publicKey, ts, sig }` |
| `GET /api/records/<id>/preview/<n>` | 30 seconds of a track on sale, as an MP3 |

The exact message to sign is in the comment above each route. `n` is the track number, and 1 for a single.

**Audio.** Files are kept in the private storage bucket `bmusic-records`. An upload link takes one file and can't
overwrite; replacing a track uses a new path. Play links last for the track plus two minutes. Storage is
capped for each artist and for the whole shop.

**Finding the holder.** `lib/bmusic/record-holder.ts` starts at the copy's first output and follows its satoshi through
each spend to the output that is unspent now. WhatsOnChain names each spend; the code checks the transaction itself, so
a wrong output can't be passed off as the copy. A second service, api.1sat.app, must agree that the last output is
unspent. The answer is remembered for a minute. A copy locked in a contract, such as a sale listing, can't be played
until one key holds it again, and a copy can be followed through 20 moves.

A copy is locked to a key under bMusicX's own protocol, `[2, 'bmusicx record copy']`, and kept in the `bmusicx records`
basket. Wallets don't let a website use the general ordinals protocol and basket.

To play, the holder's wallet uses the details it saved with the copy (`customInstructions`):

```ts
const { protocolID, keyID, counterparty } = JSON.parse(customInstructions)
const { publicKey } = await wallet.getPublicKey({ protocolID, keyID, counterparty, forSelf: true })
const ts = Date.now()
const data = Utils.toArray(`bMusicX record-play:${releaseId}:${copy}:${n}:${ts}`, 'utf8')
const { signature } = await wallet.createSignature({ protocolID, keyID, counterparty, data })
// POST { copy, n, publicKey, ts, sig: Utils.toHex(signature) } to /api/records/<releaseId>/play
```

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

These snippets have not been run against a real wallet yet.

**Protections.** Bodies are size-capped and every field is checked. Quotes are signed, so nobody can use up another
buyer's limits. A buyer key can ask for 10 quotes in 10 minutes and hold 3 unpaid copies; a network address can hold 20,
because keys are free to make. Addresses are stored only as keyed hashes. A transaction can pay for one copy only.
Settle can be called twice: the same transaction gets the same answer. After an error, send the same transaction again.

**Copy states.** `reserved` (10 minutes), `settling` (being sent), `paid`, `delivered` (not used yet), `expired`. A copy
left in `settling` means the server stopped part way. Its number is never handed out again by itself; calling settle
again finishes it.

Tests: `bun test lib/bmusic`

## Before this goes live

- With a real wallet: one purchase, one playback and one send-on. The pages have only been run against a pretend wallet and API.
- Apply `20261221_bmusic_record_audio.sql`, then `20261221b_bmusic_record_bucket.sql` as the storage tables' owner, name the reviewers, and try one real upload and playback.
- Link to `/records` from the rest of the site.
- Card payments come later.
