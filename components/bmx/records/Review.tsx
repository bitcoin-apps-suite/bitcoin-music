'use client'

import { useEffect, useState } from 'react'
import { decide, reviewLink, reviewList, say, ShopError, type ReviewAction, type ReviewStatus, type Submission, type Signer } from '@/lib/bmusic/record-client'
import { cleanText } from '@/lib/bmusic/record-copy'
import { Connect, Problem, Sleeve, usd } from './parts'
import RecordPlayer from './RecordPlayer'
import { useWallet } from './useWallet'

const TABS: [ReviewStatus, string][] = [['review', 'Waiting'], ['on_sale', 'On sale'], ['closed', 'Closed'], ['removed', 'Removed']]
const ACTIONS: Record<ReviewStatus, ReviewAction[]> = { review: ['approve', 'reject', 'remove'], on_sale: ['close', 'remove'], closed: ['remove'], removed: [] }
const LABEL: Record<ReviewAction, string> = { approve: 'Put it on sale', reject: 'Send it back', close: 'Close sales', remove: 'Remove it' }
const EFFECT: Record<ReviewAction, string> = {
  approve: 'Copies can be bought straight away. Listen to every track first.',
  reject: 'It goes back to the artist, who can swap the audio and send it again. They see your reason.',
  close: 'No more copies are sold. People who have a copy can still play it. This can’t be undone.',
  remove: 'It stops being sold, and people who have a copy can’t play it any more. The artist sees your reason. This can’t be undone.',
}
const DONE: Record<ReviewAction, string> = { approve: 'is on sale', reject: 'went back to the artist', close: 'is closed', remove: 'is removed' }

export default function Review() {
  const w = useWallet()
  const { signer } = w
  const [tab, setTab] = useState<ReviewStatus>('review')
  const [list, setList] = useState<Submission[] | null>(null)
  const [denied, setDenied] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const [news, setNews] = useState('')

  useEffect(() => {
    setList(null)
    setDenied(false)
    setProblem('')
  }, [signer])

  async function load(s: Signer, status: ReviewStatus) {
    if (busy) return
    setTab(status)
    setBusy(true)
    setDenied(false)
    setList(null)
    setProblem('')
    setNews('')
    try {
      setList(await reviewList(s, status))
    } catch (e) {
      if (e instanceof ShopError && e.status === 403) setDenied(true)
      else setProblem(say(e))
    }
    setBusy(false)
  }

  if (!signer) return <Connect w={w}>This page is for the shop’s reviewers. Connect the wallet you review with.</Connect>
  if (denied)
    return (
      <>
        <div className="rs-card">
          <h2>This wallet isn’t a reviewer</h2>
          <p>The shop’s owner chooses who reviews. To be added, send them this wallet’s identity key. It is public and safe to share.</p>
          <Key value={signer.identityKey} />
        </div>
        <button type="button" className="rs-link" onClick={() => load(signer, 'review')}>Check again</button>
      </>
    )
  return (
    <>
      <p className="rs-lead">Your wallet asks you to approve each list, each track you play and each decision.</p>
      <div className="rs-tabs" role="group" aria-label="Which records">
        {TABS.map(([s, text]) => <button key={s} type="button" aria-pressed={tab === s && !!list} disabled={busy} onClick={() => load(signer, s)}>{text}</button>)}
      </div>
      {busy && <p className="rs-lead" role="status">Approve it in your wallet…</p>}
      {problem && <Problem action="Try again" onAction={() => load(signer, tab)}>{problem}</Problem>}
      {news && <p className="rs-card rs-good" role="status">{news}</p>}
      {!list && !busy && !problem && <div className="rs-card"><p>Open the list of records waiting for review.</p><button type="button" className="sx-btn sx-gold" onClick={() => load(signer, 'review')}>Show the queue</button></div>}
      {list?.length === 0 && <div className="rs-card rs-empty"><h2>Nothing here</h2><p>{tab === 'review' ? 'No records are waiting for review.' : 'No records in this list.'}</p></div>}
      <ul className="rs-list">
        {list?.map((r) => (
          <Item key={`${r.id}:${r.revision}`} r={r} tab={tab} signer={signer} onDone={(a) => { setNews(`“${r.title}” ${DONE[a]}.`); setList((was) => was?.filter((x) => x.id !== r.id) ?? null) }} />
        ))}
      </ul>
      <details className="rs-card rs-me"><summary>Show your identity key</summary><Key value={signer.identityKey} /></details>
    </>
  )
}

function Item({ r, tab, signer, onDone }: { r: Submission; tab: ReviewStatus; signer: Signer; onDone: (a: ReviewAction) => void }) {
  const [action, setAction] = useState<ReviewAction | null>(null)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const [heard, setHeard] = useState<number[]>([])
  const needsReason = action === 'reject' || action === 'remove'

  async function go() {
    if (!action || busy) return
    const why = needsReason ? cleanText(reason, 300) : ''
    if (why === null) return setProblem('Give a short reason, up to 300 characters.')
    setBusy(true)
    setProblem('')
    try {
      await decide(signer, r, action, why)
      onDone(action)
    } catch (e) {
      setProblem(say(e))
      setBusy(false)
    }
  }
  return (
    <li className="rs-card rs-sub">
      <div className="rs-sub-art"><Sleeve cover={r.cover} title={r.title} /></div>
      <div className="rs-sub-main">
        <h2>{r.title}</h2>
        <p>{r.artist} · {r.kind === 'album' ? `album, ${r.tracks.length} tracks` : 'single'} · {r.runSize} {r.runSize === 1 ? 'copy' : 'copies'} at {usd(r.priceUsdCents)}{r.submittedAt ? ` · sent ${new Date(r.submittedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}` : ''}</p>
        {r.note && <p className="rs-note"><b>Last reason given:</b> {r.note}</p>}
        <details className="rs-me"><summary>Show the artist’s identity key</summary><Key value={r.artistIdentityKey} /></details>
        <RecordPlayer tracks={r.tracks} what="Full track" autoplay={false} source={async (n) => {
          const link = await reviewLink(signer, r.id, n)
          if (link.revision !== r.revision) throw new ShopError(409, 'the artist has changed this release; open the list again')
          setHeard((was) => (was.includes(n) ? was : [...was, n]))
          return link
        }} />
        {tab === 'review' && <p className="sx-note">You’ve opened {heard.length} of {r.tracks.length} {r.tracks.length === 1 ? 'track' : 'tracks'}.</p>}
        <div className="rs-acts">
          {ACTIONS[tab].map((a) => <button key={a} type="button" className={`rs-small${a === 'remove' ? ' rs-danger' : ''}`} aria-pressed={action === a} disabled={busy} onClick={() => { setAction(action === a ? null : a); setProblem('') }}>{LABEL[a]}</button>)}
        </div>
        {action && (
          <div className="rs-confirm">
            <p>{EFFECT[action]}</p>
            {needsReason && <div className="rs-field"><label htmlFor={`why-${r.id}`}>Reason, for the artist</label><input id={`why-${r.id}`} value={reason} maxLength={300} onChange={(e) => { setReason(e.target.value); setProblem('') }} /></div>}
            <button type="button" className="sx-btn sx-gold" disabled={busy} onClick={go}>{busy ? 'Approve it in your wallet…' : LABEL[action]}</button>
          </div>
        )}
        {problem && <Problem>{problem}</Problem>}
      </div>
    </li>
  )
}

function Key({ value }: { value: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="rs-key">
      <code>{value}</code>
      <button type="button" className="rs-small" onClick={() => navigator.clipboard.writeText(value).then(() => setCopied(true), () => {})}>{copied ? 'Copied' : 'Copy'}</button>
    </div>
  )
}
