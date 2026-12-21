/** Record shop: what the server and the pages both need. No server code here, so pages can import it. */

export const COPY_CONTENT_TYPE = 'application/vnd.bmusic.copy+json'
/**
 * The key a buyer's copy is locked to, and the wallet basket it is kept in. Both are bMusicX's own: wallets keep the
 * 1Sat ones ([0, 'onesat'] and the '1sat' basket) to themselves, and refuse a site that asks for them.
 */
export const COPY_PROTOCOL: [2, string] = [2, 'bmusicx record copy']
export const COPY_BASKET = 'bmusicx records'

export const SHOP_FEE_PCT = 5
export const MAX_RUN = 10_000
export const MAX_PRICE_CENTS = 100_000
export const MAX_TRACKS = 50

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
