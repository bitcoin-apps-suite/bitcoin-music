/** The private audio bucket, over Supabase Storage's REST API with the service role. Server-side only. */
import { base } from './db'

export const AUDIO_BUCKET = 'bmusic-records'
export const MAX_AUDIO_BYTES = 20 * 1024 * 1024

async function call(path: string, init: RequestInit): Promise<Response> {
  const { site, headers } = base()
  return fetch(`${site}/storage/v1/${path}`, { ...init, cache: 'no-store', headers: { ...headers, ...init.headers }, signal: AbortSignal.timeout(30_000) })
}

/** Storage answers with a path that starts at /object/…; anything else is not a link we asked for. */
function publicLink(path: unknown, start: string): string {
  if (typeof path !== 'string' || !path.startsWith(start)) throw new Error('storage gave no signed link')
  return `${base().site}/storage/v1${path}`
}

/** A one-file upload link (HTTP PUT). It can't overwrite: once a file is at `path`, the link stops working. */
export async function uploadLink(path: string): Promise<{ url: string; expiresAt: number }> {
  const r = await call(`object/upload/sign/${AUDIO_BUCKET}/${path}`, { method: 'POST', body: '{}' })
  if (!r.ok) throw new Error(`storage: upload link refused (${r.status})`)
  const { url } = (await r.json()) as { url?: unknown }
  const link = publicLink(url, `/object/upload/sign/${AUDIO_BUCKET}/${path}?`)
  const claims = new URL(link).searchParams.get('token')?.split('.')[1] ?? ''
  const { exp } = JSON.parse(Buffer.from(claims, 'base64url').toString('utf8') || '{}') as { exp?: number }
  if (!Number.isFinite(exp)) throw new Error('storage: the upload link has no expiry')
  return { url: link, expiresAt: exp! * 1000 }
}

/** A link that plays one file for `secs` seconds. */
export async function playLink(path: string, secs: number): Promise<string> {
  const r = await call(`object/sign/${AUDIO_BUCKET}/${path}`, { method: 'POST', body: JSON.stringify({ expiresIn: secs }) })
  if (!r.ok) throw new Error(`storage: play link refused (${r.status})`)
  return publicLink(((await r.json()) as { signedURL?: unknown }).signedURL, `/object/sign/${AUDIO_BUCKET}/${path}?`)
}

/** Read a stored file, or bytes `range[0]` to `range[1]` of it. Null = no such file, or more than `max` bytes. */
export async function readAudio(path: string, range?: [number, number], max = MAX_AUDIO_BYTES): Promise<Buffer | null> {
  const r = await call(`object/authenticated/${AUDIO_BUCKET}/${path}`, { headers: range ? { range: `bytes=${range[0]}-${range[1]}` } : {} })
  if (r.status === 400 || r.status === 404) return null
  if (!r.ok || !r.body) throw new Error(`storage: read failed (${r.status})`)
  const parts: Uint8Array[] = []
  let size = 0
  for (const reader = r.body.getReader(); ; ) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) {
      await reader.cancel()
      return null
    }
    parts.push(value)
  }
  const all = Buffer.concat(parts)
  return range && r.status !== 206 ? all.subarray(range[0], range[1] + 1) : all
}

export async function removeAudio(paths: string[]): Promise<void> {
  const r = await call(`object/${AUDIO_BUCKET}`, { method: 'DELETE', body: JSON.stringify({ prefixes: paths }) })
  if (!r.ok) throw new Error(`storage: delete failed (${r.status})`)
}
