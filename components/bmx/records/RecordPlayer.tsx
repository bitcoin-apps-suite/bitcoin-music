'use client'

import { useEffect, useRef, useState } from 'react'
import { say, type Track } from '@/lib/bmusic/record-client'
import { mmss } from '@/lib/bmx/albums'
import { Problem } from './parts'

type Props = {
  tracks: Track[]
  /** Where track n plays from. A link that expires is asked for again. */
  source: (n: number) => Promise<{ url: string; expiresAt?: string }>
  /** Under the title, e.g. "30-second preview". */
  what: string
  /** Go on to the next track by itself. Off when each track needs an approval in the wallet. */
  autoplay?: boolean
}

/** The album page's player (.sx-player, .sx-tracks) for tracks whose links are fetched when you press play. */
export default function RecordPlayer({ tracks, source, what, autoplay = true }: Props) {
  const audio = useRef<HTMLAudioElement | null>(null)
  const links = useRef(new Map<number, { url: string; expiresAt?: string }>())
  const asked = useRef(0)
  const [cur, setCur] = useState(0)
  const [state, setState] = useState<'stopped' | 'loading' | 'playing'>('stopped')
  const [pos, setPos] = useState([0, 0])
  const [problem, setProblem] = useState('')
  const t = tracks[cur]

  useEffect(() => () => { asked.current = -1 }, [])

  async function play(i: number) {
    const a = audio.current
    const track = tracks[i]
    if (!a || !track) return
    const mine = ++asked.current
    a.pause()
    setCur(i)
    setPos([0, 0])
    setProblem('')
    setState('loading')
    try {
      let link = links.current.get(track.n)
      if (!link || (link.expiresAt && Date.parse(link.expiresAt) < Date.now() + 5000)) link = await source(track.n)
      if (mine !== asked.current) return // another track was picked meanwhile
      links.current.set(track.n, link)
      a.src = link.url
      await a.play()
    } catch (e) {
      if (mine !== asked.current) return
      setState('stopped')
      // some phones only start sound straight after a tap; the link is ready now, so the next tap works
      if ((e as Error)?.name === 'NotAllowedError') setProblem('Ready. Press play again.')
      else if (a.error || e instanceof DOMException) setProblem('This track won’t play right now. Try again in a moment.')
      else setProblem(say(e))
    }
  }
  function toggle() {
    const a = audio.current
    if (!a || state === 'loading') return
    if (state === 'playing') a.pause()
    else if (a.currentSrc && !a.error && a.currentTime > 0 && !a.ended) void a.play().catch(() => play(cur))
    else void play(cur)
  }
  function ended() {
    setState('stopped')
    if (autoplay && cur + 1 < tracks.length) void play(cur + 1)
  }
  if (!t) return null
  const [now, length] = pos

  return (
    <>
      <div className="sx-player">
        <audio ref={audio} preload="none" onPlaying={() => setState('playing')} onPause={() => setState((s) => (s === 'loading' ? s : 'stopped'))} onEnded={ended}
          onTimeUpdate={(e) => setPos([e.currentTarget.currentTime, e.currentTarget.duration || 0])} />
        <div className="sx-now">
          <button className="sx-pp" type="button" onClick={toggle} aria-label={state === 'playing' ? 'Pause' : 'Play'} aria-busy={state === 'loading'}>
            {state === 'loading' ? <span className="rs-spin" /> : state === 'playing' ? '❚❚' : '▶'}
          </button>
          <div className="sx-now-t"><strong>{tracks.length > 1 ? `${t.n}. ` : ''}{t.title}</strong><span>{what}</span></div>
          <span className="sx-td">{length ? `${mmss(now)} / ${mmss(length)}` : ''}</span>
        </div>
        <input className="rs-range" type="range" min={0} max={length || 1} step="any" value={length ? now : 0} disabled={!length} aria-label="Position in the track"
          style={{ '--p': `${length ? (now / length) * 100 : 0}%` } as React.CSSProperties} onChange={(e) => { if (audio.current) audio.current.currentTime = Number(e.target.value) }} />
        {problem && <Problem>{problem}</Problem>}
      </div>
      {tracks.length > 1 && (
        <ol className="sx-tracks">
          {tracks.map((tr, i) => (
            <li key={tr.n}>
              <button type="button" className={i === cur && state !== 'stopped' ? 'on' : ''} onClick={() => (i === cur && state === 'playing' ? toggle() : play(i))}>
                <span className="sx-tn">{i === cur && state === 'playing' ? '♪' : tr.n}</span>
                <span className="sx-tt"><strong>{tr.title}</strong></span>
                <span className="sx-td">{tr.seconds ? mmss(tr.seconds) : ''}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </>
  )
}
