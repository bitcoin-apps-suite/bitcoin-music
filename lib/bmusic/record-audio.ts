/** Record shop: track audio, review and playback rules shared by app/api/records/*. */
import { getOne, rpc } from './db'
import { isIdentityKey, type RecordTrack } from './records'
import { AUDIO_BUCKET, MAX_AUDIO_BYTES, playLink, removeAudio } from './storage'

export { AUDIO_BUCKET, MAX_AUDIO_BYTES }

const MB = 1024 * 1024
const DAY = 86_400
/** Audio one artist may have stored that isn't approved yet, and the same for the whole shop. Keys are free to make. */
export const MAX_ARTIST_BYTES = 600 * MB
export const MAX_UNREVIEWED_BYTES = 3072 * MB
/** All record audio together: the server's disk is shared. */
export const MAX_TOTAL_BYTES = 10_240 * MB
export const MAX_DRAFTS = 10
/** An upload must be confirmed within this time. Upload links must run out sooner, so a deleted file can't come back. */
export const UPLOAD_SECS = 3 * 3600
/** Drafts nobody touches for this long are deleted with their audio. */
export const DRAFT_SECS = 14 * DAY

export type AudioRef = { path: string; bytes: number; seconds: number; preview: [number, number] }
export type RecordStatus = 'draft' | 'review' | 'on_sale' | 'closed' | 'removed'
export type RecordRow = {
  id: string; kind: 'track' | 'album'; title: string; artist_name: string; artist_identity_key: string; cover_url: string
  tracks: RecordTrack[] | null; run_size: number; price_cents: number; status: RecordStatus; audio_refs: Record<string, AudioRef> | null
  revision: number; submitted_at: string | null; reviewed_at: string | null; review_note: string | null; created_at: string
}

export const getRecord = (id: string) => getOne<RecordRow>('bmx_records', 'id', id)

// ── tracks ────────────────────────────────────────────────────────────────────
type Tracks = Pick<RecordRow, 'tracks' | 'title' | 'audio_refs'>

/** Every track with its length; a single is track 1, named after the release. */
export const trackList = (r: Tracks) =>
  (r.tracks ?? [{ n: 1, title: r.title }]).map((t) => ({ n: t.n, title: t.title, seconds: r.audio_refs?.[t.n]?.seconds ?? null }))

export const missingAudio = (r: Tracks): number[] => trackList(r).filter((t) => t.seconds === null).map((t) => t.n)

/** A track number from a request: a number, or its digits in a URL. Null if it isn't one. */
export function trackNo(v: unknown): number | null {
  const n = typeof v === 'string' && /^[1-9]\d?$/.test(v) ? Number(v) : v
  return Number.isInteger(n) && (n as number) >= 1 && (n as number) <= 99 ? (n as number) : null
}

export const audioRef = (r: Pick<RecordRow, 'audio_refs'>, n: number): AudioRef | null => r.audio_refs?.[String(n)] ?? null

/** A link that lasts for the track and two minutes more, so the end of a long track still loads. */
export async function trackLink(ref: AudioRef) {
  const secs = Math.min(ref.seconds + 120, 7200)
  return { url: await playLink(ref.path, secs), seconds: ref.seconds, expiresAt: new Date(Date.now() + secs * 1000).toISOString() }
}

/** Tidy up: forget old drafts and delete files nothing uses. Never fails the request that triggered it. */
export async function sweepUploads(): Promise<void> {
  try {
    const paths = await rpc<string[]>('bmx_upload_sweep', { p_draft_secs: DRAFT_SECS, p_link_secs: UPLOAD_SECS })
    if (!paths.length) return
    await removeAudio(paths)
    await rpc('bmx_uploads_gone', { p_paths: paths })
  } catch (e) {
    console.error('record shop: cleanup', e instanceof Error ? e.message : e)
  }
}

// ── review ────────────────────────────────────────────────────────────────────
/** What a reviewer's wallet signs with; keyID = String(ts), counterparty 'anyone'. Messages are above each route. */
export const REVIEWER_AUTH_PROTOCOL: [2, string] = [2, 'bmusic record reviewer']

/** Reviewers are named in RECORD_SHOP_REVIEWERS (identity keys, comma-separated). Empty = nobody. */
export const isReviewer = (key: string) =>
  (process.env.RECORD_SHOP_REVIEWERS ?? '').split(',').map((k) => k.trim()).filter(isIdentityKey).includes(key)

export type ReviewAction = 'approve' | 'reject' | 'close' | 'remove'
const ACTIONS: Record<ReviewAction, { from: RecordStatus[]; to: RecordStatus }> = {
  approve: { from: ['review'], to: 'on_sale' },
  reject: { from: ['review'], to: 'draft' },
  close: { from: ['on_sale'], to: 'closed' },
  remove: { from: ['review', 'on_sale', 'closed'], to: 'removed' },
}
export const isReviewAction = (v: unknown): v is ReviewAction => typeof v === 'string' && Object.hasOwn(ACTIONS, v)
/** The status `action` leads to from `status`, or null if it isn't allowed there. */
export const afterReview = (action: ReviewAction, status: RecordStatus): RecordStatus | null =>
  ACTIONS[action].from.includes(status) ? ACTIONS[action].to : null

/** Owners can still play a record whose sales have stopped, but not one that was removed. */
export const ownersCanPlay = (status: RecordStatus) => status === 'on_sale' || status === 'closed'
