import { randomUUID } from 'node:crypto'
import { NextResponse } from 'next/server'
import { insert, query } from '@/lib/bmusic/db'
import { ARTIST_AUTH_PROTOCOL, verifyWalletSig } from '@/lib/bmusic/listeners'
import { MAX_DRAFTS, sweepUploads } from '@/lib/bmusic/record-audio'
import { fail, ipHash, readJson, shopRoute, tooMany, within } from '@/lib/bmusic/record-shop'
import { cleanDraft, isIdentityKey } from '@/lib/bmusic/records'

export const dynamic = 'force-dynamic'

/**
 * An artist creates a draft release. Body: { identityKey, ts, sig, draft } where `draft` is a JSON STRING, so the exact
 * bytes are signed: sig = createSignature({ protocolID: ARTIST_AUTH_PROTOCOL, keyID: String(ts), counterparty: 'anyone',
 * data: utf8("record-release:<ts>:<draft>") }). Draft: { kind, title, artistName, coverUrl, runSize, priceCents,
 * tracks?: [{ title, seconds? }], payoutAddress?, owns_rights: true, suno_terms_ok: true }.
 */
export const POST = shopRoute(async (request) => {
  const b = await readJson(request, 64_000)
  if (!b || !isIdentityKey(b.identityKey) || typeof b.ts !== 'number' || typeof b.sig !== 'string' || typeof b.draft !== 'string')
    return fail(400, 'identityKey, ts, sig and draft (a JSON string) are required')
  const { identityKey, ts, sig, draft } = b
  if (!(await within(`release:ip:${ipHash(request)}`, 30))) return tooMany()
  if (!(await verifyWalletSig(identityKey, ARTIST_AUTH_PROTOCOL, String(ts), `record-release:${ts}:${draft}`, sig, ts))) return fail(401, 'bad signature')
  if (!(await within(`release:key:${identityKey}`, 20, 86_400))) return tooMany()

  let parsed: unknown
  try {
    parsed = JSON.parse(draft)
  } catch {}
  if (!parsed || typeof parsed !== 'object') return fail(400, 'draft must be a JSON object')
  const clean = cleanDraft(parsed as Record<string, unknown>)
  if ('error' in clean) return fail(400, clean.error)

  await sweepUploads()
  const drafts = await query(`bmx_records?artist_identity_key=eq.${identityKey}&status=eq.draft&select=id&limit=${MAX_DRAFTS}`)
  if (drafts.length >= MAX_DRAFTS) return fail(409, `you already have ${MAX_DRAFTS} drafts; publish one first`)

  const id = randomUUID()
  await insert('bmx_records', { id, artist_identity_key: identityKey, ...clean.row })
  return NextResponse.json({ releaseId: id, status: 'draft' }, { status: 201 })
})

export { OPTIONS } from '@/lib/bmusic/record-shop'
