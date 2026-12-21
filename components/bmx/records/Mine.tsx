'use client'

import { useEffect, useState } from 'react'
import { copiesIn, myReleases, playLink, say, type Copy, type Release, type Signer } from '@/lib/bmusic/record-client'
import { Connect, Problem, Thumb, usd } from './parts'
import RecordPlayer from './RecordPlayer'
import { useWallet } from './useWallet'

export const STATUS: Record<Release['status'], string> = { draft: 'Draft', review: 'Waiting for review', on_sale: 'On sale', closed: 'Sales closed', removed: 'Removed' }

/** Load something the wallet is asked about, when the person presses the button. */
function useAsk<T>(ask: (s: Signer) => Promise<T>, signer: Signer | null) {
  const [data, setData] = useState<T | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  useEffect(() => {
    setData(null)
    setProblem('')
  }, [signer])
  const go = async () => {
    if (!signer || busy) return
    setBusy(true)
    setProblem('')
    await ask(signer).then(setData, (e) => setProblem(say(e)))
    setBusy(false)
  }
  return { data, busy, problem, go }
}

export default function Mine() {
  const w = useWallet()
  const { signer } = w
  const copies = useAsk<Copy[]>((s) => copiesIn(s.wallet), signer)
  const releases = useAsk<Release[]>(myReleases, signer)
  const [open, setOpen] = useState<string | null>(null)

  if (!signer) return <Connect w={w}>Your copies are in your wallet. Connect it to play them in full, or to see the records you’ve released.</Connect>

  return (
    <>
      <section className="rs-sec" aria-labelledby="copies-h">
        <h2 className="rs-h" id="copies-h">My copies</h2>
        {!copies.data && (
          <div className="rs-card">
            <p>The site asks your wallet for the bMusicX records it holds, and nothing else.</p>
            <button type="button" className="sx-btn sx-gold" onClick={copies.go} disabled={copies.busy}>{copies.busy ? 'Checking your wallet…' : 'Show my copies'}</button>
          </div>
        )}
        {copies.problem && <Problem>{copies.problem}</Problem>}
        {copies.data?.length === 0 && <div className="rs-card rs-empty"><h3>No copies in this wallet</h3><p>When you buy a record, it appears here.</p><a className="sx-btn sx-ghost" href="/records">Go to the record shop</a></div>}
        <ul className="rs-list">
          {copies.data?.map((c) => {
            const id = `${c.releaseId}-${c.copy}`
            return (
              <li key={id} className="rs-card">
                <div className="rs-row">
                  <Thumb cover={c.cover} title={c.title} />
                  <div className="rs-row-t"><strong>{c.title}</strong><span>{c.artist}</span><span className="rs-gold">Copy {c.copy} of {c.runSize}</span></div>
                  <button type="button" className="rs-small" aria-expanded={open === id} onClick={() => setOpen(open === id ? null : id)}>{open === id ? 'Close' : 'Play'}</button>
                </div>
                {open === id && <RecordPlayer tracks={c.tracks} what="Full track" source={(n) => playLink(signer.wallet, c, n)} />}
              </li>
            )
          })}
        </ul>
      </section>

      <section className="rs-sec" aria-labelledby="releases-h">
        <h2 className="rs-h" id="releases-h">Records I’ve released</h2>
        {!releases.data && (
          <div className="rs-card">
            <p>For artists. Your wallet asks you to sign once, to show the releases are yours.</p>
            <button type="button" className="sx-btn sx-ghost" onClick={releases.go} disabled={releases.busy}>{releases.busy ? 'Waiting for your wallet…' : 'Show my releases'}</button>
          </div>
        )}
        {releases.problem && <Problem>{releases.problem}</Problem>}
        {releases.data?.length === 0 && <div className="rs-card rs-empty"><h3>No releases yet</h3><p>Sell a track or an album as a limited run. You get 95% of every sale.</p><a className="sx-btn sx-ghost" href="/records/new">Release a record</a></div>}
        <ul className="rs-list">
          {releases.data?.map((r) => {
            const missing = r.tracks.filter((t) => !t.uploaded).length
            return (
              <li key={r.id} className="rs-card">
                <div className="rs-row">
                  <div className="rs-row-t"><strong>{r.title}</strong><span>{r.kind === 'album' ? `Album, ${r.tracks.length} tracks` : 'Single'} · {r.runSize} {r.runSize === 1 ? 'copy' : 'copies'} at {usd(r.priceUsdCents)}</span></div>
                  <span className={`sx-chip${r.status === 'on_sale' ? ' sx-chip-gold' : ''}`}>{r.status === 'draft' && r.note ? 'Sent back' : STATUS[r.status]}</span>
                </div>
                {r.note && (r.status === 'draft' || r.status === 'removed') && <p className="rs-note"><b>The reviewer said:</b> {r.note}</p>}
                {r.status === 'draft' && <div className="rs-row"><p className="rs-row-t">{missing ? `${missing} of ${r.tracks.length} still ${missing === 1 ? 'needs' : 'need'} an MP3` : 'Every track is uploaded'}</p><a className="rs-small" href={`/records/new?draft=${encodeURIComponent(r.id)}`}>Continue</a></div>}
                {(r.status === 'on_sale' || r.status === 'closed') && <a className="rs-link" href={`/records/${encodeURIComponent(r.id)}`}>See its page</a>}
              </li>
            )
          })}
        </ul>
      </section>
    </>
  )
}
