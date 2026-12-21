import { audioRef, getRecord, trackNo } from '@/lib/bmusic/record-audio'
import { byteRange } from '@/lib/bmusic/mp3'
import { fail, ipHash, shopRoute, tooMany, within } from '@/lib/bmusic/record-shop'
import { isUuid } from '@/lib/bmusic/records'
import { readAudio } from '@/lib/bmusic/storage'

export const dynamic = 'force-dynamic'

/** Anyone can hear 30 seconds of each track of a record on sale. Cached for 10 minutes, so a removed record goes quiet soon. */
export const GET = shopRoute(async (request, { params }: { params: Promise<{ releaseId: string; track: string }> }) => {
  const { releaseId, track } = await params
  const n = trackNo(track)
  if (!isUuid(releaseId) || !n) return fail(404, 'no such track')
  if (!(await within(`preview:ip:${ipHash(request)}`, 120))) return tooMany()
  const release = await getRecord(releaseId)
  const ref = release?.status === 'on_sale' ? audioRef(release, n) : null
  if (!ref) return fail(404, 'no such track')

  const [first, last] = ref.preview
  const size = last - first + 1
  const headers = { 'content-type': 'audio/mpeg', 'accept-ranges': 'bytes', 'cache-control': 'public, max-age=600, s-maxage=600' }
  const part = byteRange(request.headers.get('range'), size)
  if (part === 'bad') return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } })
  const [from, to] = part ?? [0, size - 1]
  const audio = await readAudio(ref.path, [first + from, first + to])
  if (audio?.length !== to - from + 1) throw new Error('preview: the stored file is missing or short')
  return new Response(new Uint8Array(audio), part ? { status: 206, headers: { ...headers, 'content-range': `bytes ${from}-${to}/${size}` } } : { headers })
})

export { OPTIONS } from '@/lib/bmusic/record-shop'
