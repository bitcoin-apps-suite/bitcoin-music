/** Reading MP3 files without ffmpeg: is it really one, how long is it, and which bytes make a 30-second preview. */

const KBPS_V1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
const KBPS_V2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
const RATES = [44100, 48000, 32000]

export const PREVIEW_SECONDS = 30
const MIN_SECONDS = 5
/** Bytes allowed after the last frame: end tags, padding or a cut-off frame. */
const MAX_TAIL = 65_536

type Frame = { length: number; samples: number; rate: number; version: number; mono: boolean }

/** The Layer III frame header at `p`, or null. Free-format and reserved values are refused. */
export function readFrame(b: Uint8Array, p: number): Frame | null {
  if (p < 0 || p + 4 > b.length || b[p] !== 0xff || (b[p + 1] & 0xe0) !== 0xe0) return null
  const version = (b[p + 1] >> 3) & 3 // 3 = MPEG 1, 2 = MPEG 2, 0 = MPEG 2.5
  const kbps = (version === 3 ? KBPS_V1 : KBPS_V2)[b[p + 2] >> 4]
  const base = RATES[(b[p + 2] >> 2) & 3]
  if (version === 1 || ((b[p + 1] >> 1) & 3) !== 1 || !kbps || !base || (b[p + 3] & 3) === 2) return null
  const rate = version === 3 ? base : version === 2 ? base / 2 : base / 4
  const samples = version === 3 ? 1152 : 576
  return { length: Math.floor((samples * kbps * 125) / rate) + ((b[p + 2] >> 1) & 1), samples, rate, version, mono: b[p + 3] >> 6 === 3 }
}

/** Where the audio starts: past any ID3v2 tags and the zero padding some encoders leave after them. */
function skipId3(b: Uint8Array): number {
  let p = 0
  while (p + 10 <= b.length && b[p] === 0x49 && b[p + 1] === 0x44 && b[p + 2] === 0x33) {
    const size = b.subarray(p + 6, p + 10)
    if (size.some((x) => x > 0x7f)) return b.length // not a real tag size
    p += 10 + size.reduce((n, x) => n * 128 + x, 0) + (b[p + 5] & 0x10 ? 10 : 0)
    while (b[p] === 0) p++
  }
  return p
}

/** The first frame may hold only encoder notes about the whole file (Xing, Info or VBRI), not sound. */
function isInfoFrame(b: Uint8Array, p: number, f: Frame): boolean {
  const word = (at: number) => String.fromCharCode(...b.subarray(at, at + 4))
  const xing = word(p + 4 + (f.version === 3 ? (f.mono ? 17 : 32) : f.mono ? 9 : 17))
  return xing === 'Xing' || xing === 'Info' || word(p + 36) === 'VBRI'
}

export type Mp3 = { seconds: number; preview: [number, number] }

/**
 * Walk every frame of an untrusted file. `preview` is the first and last byte (inclusive) of a run of whole frames:
 * 30 seconds, starting 30 seconds in when the track is long enough, and never more than half the track.
 */
export function readMp3(b: Uint8Array): Mp3 | { error: string } {
  let p = skipId3(b)
  const first = readFrame(b, p)
  if (!first) return { error: 'this file isn’t an MP3' }
  if (isInfoFrame(b, p, first)) p += first.length
  const starts: number[] = []
  for (;;) {
    const f = readFrame(b, p)
    if (!f || f.rate !== first.rate || f.version !== first.version || p + f.length > b.length) break
    starts.push(p)
    p += f.length
  }
  if (b.length - p > MAX_TAIL) return { error: 'this MP3 is damaged or has other data in it; export it again' }
  const perSecond = first.rate / first.samples
  const seconds = starts.length / perSecond
  if (seconds < MIN_SECONDS) return { error: `a track must be at least ${MIN_SECONDS} seconds long` }

  const want = Math.floor(PREVIEW_SECONDS * perSecond)
  const count = Math.min(want, Math.floor(starts.length / 2))
  const from = starts.length >= want * 3 ? want : 0
  return { seconds: Math.round(seconds), preview: [starts[from], starts[from + count] - 1] }
}

/** One HTTP byte range within `size` bytes (audio players need these). Null = send everything. */
export function byteRange(header: string | null, size: number): [number, number] | null | 'bad' {
  const m = /^bytes=(\d{0,9})-(\d{0,9})$/.exec(header ?? '')
  if (!m || (!m[1] && !m[2])) return null
  const from = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]))
  const to = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1
  return from <= to && from < size ? [from, to] : 'bad'
}
