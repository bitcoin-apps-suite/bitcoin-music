import { NextResponse } from 'next/server'
import { updateWhere } from '@/lib/bmusic/db'
import { ARTIST_AUTH_PROTOCOL, verifyWalletSig } from '@/lib/bmusic/listeners'
import { fail, ipHash, readJson, shopRoute, tooMany, within } from '@/lib/bmusic/record-shop'
import { isIdentityKey, isUuid } from '@/lib/bmusic/records'

export const dynamic = 'force-dynamic'

/**
 * The artist puts their own draft on sale. Body: { identityKey, ts, sig }; sig = createSignature({ protocolID:
 * ARTIST_AUTH_PROTOCOL, keyID: String(ts), counterparty: 'anyone', data: utf8("record-publish:<releaseId>:<ts>") }).
 */
export const POST = shopRoute(async (request, { params }: { params: Promise<{ releaseId: string }> }) => {
  const { releaseId } = await params
  const b = await readJson(request, 4096)
  if (!isUuid(releaseId) || !b || !isIdentityKey(b.identityKey) || typeof b.ts !== 'number' || typeof b.sig !== 'string')
    return fail(400, 'identityKey, ts and sig are required')
  const { identityKey, ts, sig } = b
  if (!(await within(`release:ip:${ipHash(request)}`, 30))) return tooMany()
  if (!(await verifyWalletSig(identityKey, ARTIST_AUTH_PROTOCOL, String(ts), `record-publish:${releaseId}:${ts}`, sig, ts))) return fail(401, 'bad signature')

  const done = await updateWhere('bmx_records', { id: releaseId, artist_identity_key: identityKey, status: 'draft' }, { status: 'on_sale' })
  return done.length ? NextResponse.json({ releaseId, status: 'on_sale' }) : fail(404, 'you have no draft with that id')
})

export { OPTIONS } from '@/lib/bmusic/record-shop'
