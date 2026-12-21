'use client'

import { useEffect, useRef, useState } from 'react'
import { confirmUpload, myReleases, putFile, saveDraft, say, sendForReview, ShopError, uploadSlot, type Draft, type Release, type Signer } from '@/lib/bmusic/record-client'
import { cleanText, cleanUrl, isUuid, MAX_PRICE_CENTS, MAX_RUN, MAX_TRACKS, SHOP_FEE_PCT } from '@/lib/bmusic/record-copy'
import { mmss } from '@/lib/bmx/albums'
import { STATUS } from './Mine'
import { Connect, Problem, Sleeve, usd } from './parts'
import { useWallet } from './useWallet'

const MAX_MB = 20
const FORM = 'bmx:record-form'
type Form = { kind: 'track' | 'album'; title: string; artist: string; cover: string; run: string; price: string; payout: string; tracks: string[]; rights: boolean; suno: boolean }
const blank: Form = { kind: 'track', title: '', artist: '', cover: '', run: '100', price: '5.00', payout: '', tracks: [''], rights: false, suno: false }

const read = (key: string): Partial<Form> => {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? '{}') as Partial<Form>) ?? {}
  } catch {
    return {}
  }
}

/** The form as a draft, or what is still wrong with it. The shop checks everything again. */
function toDraft(f: Form): { draft: Draft } | { errors: Partial<Record<keyof Form, string>> } {
  const errors: Partial<Record<keyof Form, string>> = {}
  const title = cleanText(f.title, 120)
  const artistName = cleanText(f.artist, 80)
  const coverUrl = cleanUrl(f.cover.trim())
  const payoutAddress = f.payout.trim()
  const runSize = /^\d+$/.test(f.run.trim()) ? Number(f.run) : NaN
  const priceCents = /^\d+(\.\d{1,2})?$/.test(f.price.trim()) ? Math.round(Number(f.price) * 100) : NaN
  if (!title) errors.title = 'Give it a title, up to 120 characters.'
  if (!artistName) errors.artist = 'Give the artist’s name, up to 80 characters.'
  if (!coverUrl) errors.cover = 'Give a link to the picture that starts with https://'
  if (!(runSize >= 1 && runSize <= MAX_RUN)) errors.run = `A whole number from 1 to ${MAX_RUN.toLocaleString('en-GB')}.`
  if (!(priceCents >= 1 && priceCents <= MAX_PRICE_CENTS)) errors.price = `From $0.01 to ${usd(MAX_PRICE_CENTS)}.`
  if (!/^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(payoutAddress)) errors.payout = 'Paste a BSV address. It starts with 1.'
  if (f.kind === 'album' && f.tracks.some((t) => !cleanText(t, 120))) errors.tracks = 'Give every track a title, up to 120 characters.'
  if (!f.rights) errors.rights = 'You can only sell music you hold the rights to.'
  if (!f.suno) errors.suno = 'Please confirm this too.'
  if (Object.keys(errors).length) return { errors }
  return {
    draft: {
      kind: f.kind, title: title!, artistName: artistName!, coverUrl: coverUrl!, runSize, priceCents, payoutAddress,
      ...(f.kind === 'album' ? { tracks: f.tracks.map((t) => ({ title: cleanText(t, 120)! })) } : {}), owns_rights: true, suno_terms_ok: true,
    },
  }
}

export default function NewRelease() {
  const w = useWallet()
  const { signer } = w
  const [draftId, setDraftId] = useState<string | null>(null)
  const [release, setRelease] = useState<Release | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')

  useEffect(() => {
    const id = new URLSearchParams(location.search).get('draft')
    if (isUuid(id)) setDraftId(id)
  }, [])

  async function open(s: Signer, id: string) {
    setBusy(true)
    setProblem('')
    try {
      const found = (await myReleases(s)).find((r) => r.id === id)
      if (found) setRelease(found)
      else setProblem('This wallet has no draft with that link. A draft is deleted after 14 days without a change.')
    } catch (e) {
      setProblem(say(e))
    }
    setBusy(false)
  }
  function saved(id: string, d: Draft) {
    history.replaceState(null, '', `/records/new?draft=${id}`)
    setDraftId(id)
    setRelease({
      id, kind: d.kind, title: d.title, status: 'draft', runSize: d.runSize, priceUsdCents: d.priceCents, note: null, submittedAt: null, createdAt: '',
      tracks: (d.tracks ?? [{ title: d.title }]).map((t, i) => ({ n: i + 1, title: t.title, seconds: null, uploaded: false })),
    })
    scrollTo(0, 0)
  }

  if (!draftId) return <Details w={w} onSaved={saved} />
  if (!signer) return <Connect w={w}>Connect the wallet you saved this draft with.</Connect>
  if (!release)
    return (
      <div className="rs-card">
        <h2>Open your draft</h2>
        <p>Your wallet asks you to sign once, to show the draft is yours.</p>
        <button type="button" className="sx-btn sx-gold" disabled={busy} onClick={() => open(signer, draftId)}>{busy ? 'Waiting for your wallet…' : 'Open my draft'}</button>
        {problem && <Problem>{problem}</Problem>}
        <p className="sx-note"><a className="rs-link" href="/records/new">Start a new one instead</a></p>
      </div>
    )
  return <Upload key={release.id} signer={signer} release={release} />
}

// ── step 1: the details ───────────────────────────────────────────────────────
function Details({ w, onSaved }: { w: ReturnType<typeof useWallet>; onSaved: (id: string, d: Draft) => void }) {
  const [f, setF] = useState<Form>(blank)
  const [ready, setReady] = useState(false)
  const [tried, setTried] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const form = useRef<HTMLFormElement>(null)

  // What you type stays in this browser until the draft is saved. ?from=<id> starts from a release made here before.
  useEffect(() => {
    const from = new URLSearchParams(location.search).get('from')
    setF({ ...blank, ...read(isUuid(from) ? `${FORM}:${from}` : FORM), rights: false, suno: false })
    setReady(true)
  }, [])
  useEffect(() => {
    if (ready) localStorage.setItem(FORM, JSON.stringify(f))
  }, [f, ready])

  const set = (patch: Partial<Form>) => setF((was) => ({ ...was, ...patch }))
  const result = toDraft(f)
  const errors = tried && 'errors' in result ? result.errors : {}
  const cents = Math.round(Number(f.price) * 100)
  const fee = Math.floor((cents * SHOP_FEE_PCT) / 100)

  async function save(e: React.FormEvent) {
    e.preventDefault()
    setTried(true)
    setProblem('')
    if ('errors' in result) {
      requestAnimationFrame(() => form.current?.querySelector<HTMLElement>('[aria-invalid=true]')?.focus())
      return
    }
    if (!w.signer || busy) return
    setBusy(true)
    try {
      const { releaseId } = await saveDraft(w.signer, result.draft)
      localStorage.setItem(`${FORM}:${releaseId}`, JSON.stringify(f)) // to start again from, if it is ever sent back
      localStorage.removeItem(FORM)
      onSaved(releaseId, result.draft)
    } catch (err) {
      setProblem(say(err))
      setBusy(false)
    }
  }
  const field = (k: 'title' | 'artist' | 'cover' | 'run' | 'price' | 'payout', label: string, help: string, extra: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <div className="rs-field">
      <label htmlFor={`f-${k}`}>{label}</label>
      <input id={`f-${k}`} value={f[k]} onChange={(e) => set({ [k]: e.target.value })} aria-invalid={!!errors[k]} aria-describedby={`h-${k}`} autoComplete="off" {...extra} />
      <small id={`h-${k}`} className={errors[k] ? 'rs-bad' : ''}>{errors[k] ?? help}</small>
    </div>
  )

  return (
    <form className="rs-form" onSubmit={save} noValidate ref={form}>
      <div className="rs-card rs-split">
        <h2>You get 95%, the shop keeps 5%</h2>
        <p>Both are paid inside the buyer’s own payment, so the shop never holds your money. Buyers pay in BSV.{cents > 0 && cents <= MAX_PRICE_CENTS ? ` On a ${usd(cents)} copy you get about ${usd(cents - fee)}.` : ''}</p>
      </div>

      <fieldset className="rs-kind">
        <legend>What are you releasing?</legend>
        {(['track', 'album'] as const).map((k) => (
          <label key={k} className={f.kind === k ? 'on' : ''}><input type="radio" name="kind" checked={f.kind === k} onChange={() => set({ kind: k })} />{k === 'track' ? 'A single track' : 'An album'}</label>
        ))}
      </fieldset>

      {field('title', f.kind === 'album' ? 'Album title' : 'Track title', 'As it should appear on every copy.', { maxLength: 120 })}
      {field('artist', 'Artist name', 'Yours, or the name you release under.', { maxLength: 80 })}
      <div className="rs-cover">
        {field('cover', 'Link to the cover picture', 'A square picture, already online. The link must start with https:// and keep working.', { maxLength: 500, inputMode: 'url', placeholder: 'https://' })}
        <div className="rs-cover-p"><Sleeve cover={f.cover.trim()} title={f.title || '♪'} /></div>
      </div>

      {f.kind === 'album' && (
        <div className="rs-field" role="group" aria-label="Tracks">
          <span className="rs-label">Tracks, in order</span>
          {f.tracks.map((t, i) => (
            <div key={i} className="rs-track">
              <span className="sx-tn">{i + 1}</span>
              <input value={t} maxLength={120} aria-label={`Track ${i + 1} title`} aria-invalid={!!errors.tracks && !cleanText(t, 120)} autoComplete="off" onChange={(e) => set({ tracks: f.tracks.map((x, j) => (j === i ? e.target.value : x)) })} />
              <button type="button" className="rs-small" disabled={f.tracks.length === 1} aria-label={`Remove track ${i + 1}`} onClick={() => set({ tracks: f.tracks.filter((_, j) => j !== i) })}>Remove</button>
            </div>
          ))}
          {errors.tracks && <small className="rs-bad">{errors.tracks}</small>}
          <button type="button" className="rs-small rs-add" disabled={f.tracks.length >= MAX_TRACKS} onClick={() => set({ tracks: [...f.tracks, ''] })}>Add a track</button>
        </div>
      )}

      <div className="rs-two">
        {field('run', 'How many copies', `From 1 to ${MAX_RUN.toLocaleString('en-GB')}. Buyers get “copy 1 of ${/^\d+$/.test(f.run.trim()) ? Number(f.run) : 'N'}” and so on. It can’t change later.`, { inputMode: 'numeric' })}
        {field('price', 'Price in US dollars', 'Buyers pay the same value in BSV.', { inputMode: 'decimal' })}
      </div>
      {field('payout', 'BSV address for your 95%', 'Every sale is paid straight to this address. Check it carefully: the shop can’t get a payment back.', { spellCheck: false, placeholder: '1…' })}

      <fieldset className="rs-checks">
        <legend>Your rights</legend>
        <label><input type="checkbox" checked={f.rights} aria-invalid={!!errors.rights} onChange={(e) => set({ rights: e.target.checked })} /><span>I hold the rights to this music and I’m allowed to sell copies of it.{errors.rights && <small className="rs-bad">{errors.rights}</small>}</span></label>
        <label><input type="checkbox" checked={f.suno} aria-invalid={!!errors.suno} onChange={(e) => set({ suno: e.target.checked })} /><span>If any of it was made with Suno, my Suno plan lets me sell it.{errors.suno && <small className="rs-bad">{errors.suno}</small>}</span></label>
      </fieldset>

      {problem && <Problem>{problem}</Problem>}
      {w.signer
        ? <button type="submit" className="sx-btn sx-gold" disabled={busy}>{busy ? 'Approve it in your wallet…' : 'Save and add the music'}</button>
        : <button type="button" className="sx-btn sx-gold" onClick={w.connect} disabled={w.checking}>{w.checking ? 'Looking for your wallet…' : 'Connect bWalletX to save'}</button>}
      <p className="sx-note">What you type is kept in this browser until you save. After that, find your draft in <a href="/records/mine">My records</a>. Drafts are deleted after 14 days without a change.</p>
    </form>
  )
}

// ── step 2: the music ─────────────────────────────────────────────────────────
type Row = { n: number; title: string; seconds: number | null; at: 'idle' | 'asking' | 'sending' | 'checking'; part: number; problem: string; unchecked?: string }

function Upload({ signer, release }: { signer: Signer; release: Release }) {
  const [rows, setRows] = useState<Row[]>(() => release.tracks.map((t) => ({ n: t.n, title: t.title, seconds: t.uploaded ? t.seconds : null, at: 'idle', part: 0, problem: '' })))
  const [status, setStatus] = useState(release.status)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const set = (n: number, patch: Partial<Row>) => setRows((was) => was.map((r) => (r.n === n ? { ...r, ...patch } : r)))
  const working = rows.some((r) => r.at !== 'idle')
  const missing = rows.filter((r) => !r.seconds).length

  useEffect(() => {
    if (!working) return
    const warn = (e: BeforeUnloadEvent) => e.preventDefault()
    addEventListener('beforeunload', warn)
    return () => removeEventListener('beforeunload', warn)
  }, [working])

  async function check(n: number, uploadId: string) {
    set(n, { at: 'checking', problem: '' })
    try {
      const { seconds } = await confirmUpload(signer, release.id, n, uploadId)
      set(n, { at: 'idle', seconds, unchecked: undefined })
    } catch (e) {
      // the file is there but wasn't checked (a no in the wallet, or the shop was busy): check it again without uploading
      const over = e instanceof ShopError && [404, 409, 422].includes(e.status)
      set(n, { at: 'idle', problem: say(e), unchecked: over ? undefined : uploadId })
    }
  }
  async function upload(n: number, file: File | undefined) {
    if (!file) return
    if (!/\.mp3$/i.test(file.name) && file.type !== 'audio/mpeg') return set(n, { problem: 'That isn’t an MP3. Choose a file that ends in .mp3.' })
    if (file.size > MAX_MB * 1024 * 1024) return set(n, { problem: `That file is over ${MAX_MB} MB. Export a smaller MP3 and try again.` })
    if (!file.size) return set(n, { problem: 'That file is empty.' })
    set(n, { at: 'asking', part: 0, problem: '', unchecked: undefined })
    try {
      const slot = await uploadSlot(signer, release.id, n)
      set(n, { at: 'sending' })
      await putFile(slot, file, (part) => set(n, { part }))
      await check(n, slot.uploadId)
    } catch (e) {
      set(n, { at: 'idle', problem: say(e) })
    }
  }
  async function send() {
    setBusy(true)
    setProblem('')
    await sendForReview(signer, release.id).then((r) => setStatus(r.status), (e) => setProblem(say(e)))
    setBusy(false)
  }

  if (status !== 'draft')
    return (
      <div className="rs-card rs-good" role="status">
        <h2>{status === 'review' ? `“${release.title}” is waiting for review` : `“${release.title}”: ${STATUS[status].toLowerCase()}`}</h2>
        <p>{status === 'review' ? 'Someone will listen to it, then put it on sale or send it back with a reason. You’ll see which in My records.' : 'This release can’t be changed now.'}</p>
        <a className="sx-btn sx-ghost" href="/records/mine">Go to My records</a>
      </div>
    )
  return (
    <div className="rs-form">
      <div className="rs-card">
        <h2>{release.title}</h2>
        <p>{release.kind === 'album' ? `Album, ${rows.length} tracks` : 'Single'} · {release.runSize} {release.runSize === 1 ? 'copy' : 'copies'} at {usd(release.priceUsdCents)}. Your draft is saved, so you can leave and come back.</p>
        {release.note && <p className="rs-note"><b>The reviewer said:</b> {release.note}</p>}
        <p className="sx-note">These details can’t be edited. To change them, <a className="rs-link" href={`/records/new?from=${encodeURIComponent(release.id)}`}>make a new release</a>.</p>
      </div>

      <h2 className="rs-h">Add the music</h2>
      <p className="rs-lead">One MP3 for each track, up to {MAX_MB} MB each. Your wallet asks you to approve twice per track: once before the upload and once after.</p>
      <ol className="rs-list">
        {rows.map((r) => (
          <li key={r.n} className="rs-card">
            <div className="rs-row">
              <span className="sx-tn">{r.n}</span>
              <div className="rs-row-t">
                <strong>{r.title}</strong>
                <span role="status">
                  {r.at === 'asking' ? 'Approve it in your wallet' : r.at === 'sending' ? `Uploading, ${Math.round(r.part * 100)}%` : r.at === 'checking' ? 'Approve again in your wallet to check the file' : r.seconds ? `Uploaded · ${mmss(r.seconds)}` : 'No MP3 yet'}
                </span>
              </div>
              {r.at === 'idle' && (r.unchecked
                ? <button type="button" className="rs-small" onClick={() => check(r.n, r.unchecked!)}>Check the file</button>
                : <label className="rs-small rs-file">{r.seconds ? 'Replace' : 'Choose MP3'}<input type="file" accept=".mp3,audio/mpeg" aria-label={`MP3 for track ${r.n}, ${r.title}`} onChange={(e) => { void upload(r.n, e.target.files?.[0]); e.target.value = '' }} /></label>)}
            </div>
            {r.at === 'sending' && <progress className="rs-progress" value={r.part} max={1} aria-label={`Upload of track ${r.n}`} />}
            {r.problem && <Problem>{r.problem}</Problem>}
          </li>
        ))}
      </ol>

      {problem && <Problem>{problem}</Problem>}
      <div className="rs-card">
        <h2>Send for review</h2>
        <p>A reviewer listens before anything goes on sale. Once you send it, nothing in it can change.</p>
        <button type="button" className="sx-btn sx-gold" disabled={busy || working || missing > 0} onClick={send}>{busy ? 'Approve it in your wallet…' : 'Send for review'}</button>
        {missing > 0 && <p className="sx-note">{missing} {missing === 1 ? 'track still needs' : 'tracks still need'} an MP3.</p>}
      </div>
    </div>
  )
}
