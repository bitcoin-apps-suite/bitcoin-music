'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  boughtCopy, copiesIn, finish, makePayment, oneRecord, playLink, previewUrl, purchases, reserve, say, settle, ShopError,
  type Copy, type FullRecord, type Purchase, type Signer,
} from '@/lib/bmusic/record-client'
import { mmss } from '@/lib/bmx/albums'
import { bsv, Problem, Sleeve, usd } from './parts'
import RecordPlayer from './RecordPlayer'
import { useWallet } from './useWallet'

/** Set once this wallet has let the site see its records, so a later visit can look without a surprise question. */
const SEEN = 'bmx:records-seen'

type Step = 'idle' | 'reserving' | 'paying' | 'sending'

export default function RecordPage({ id }: { id: string }) {
  const w = useWallet()
  const [record, setRecord] = useState<FullRecord | null | 'gone'>(null)
  const [loadProblem, setLoadProblem] = useState('')
  const [step, setStep] = useState<Step>('idle')
  const [problem, setProblem] = useState('')
  const [purchase, setPurchase] = useState<Purchase | null>(null)
  const [untold, setUntold] = useState<Purchase | null>(null)
  const [copies, setCopies] = useState<Copy[] | null>(null)
  const [chosen, setChosen] = useState(0)
  const [looking, setLooking] = useState(false)
  const [lookProblem, setLookProblem] = useState('')
  const [left, setLeft] = useState<number | null>(null)
  const busy = useRef(false)

  const load = useCallback(() => {
    setLoadProblem('')
    oneRecord(id).then(setRecord).catch((e) => (e instanceof ShopError && e.status === 404 ? setRecord('gone') : setLoadProblem(say(e))))
  }, [id])
  useEffect(load, [load])

  // Carry on with a purchase a reload interrupted.
  useEffect(() => {
    const p = purchases.get(id)
    if (!p) return
    if (p.paid) setUntold(p)
    else if (!p.rawTx && Date.parse(p.quote.expiresAt) <= Date.now()) purchases.drop(id)
    else setPurchase(p)
  }, [id])

  // The 10-minute countdown, until the payment is made.
  const until = purchase && !purchase.rawTx ? purchase.quote.expiresAt : null
  useEffect(() => {
    if (!until) return setLeft(null)
    const tick = () => {
      const s = Math.max(0, Math.ceil((Date.parse(until) - Date.now()) / 1000))
      setLeft(s)
      if (!s && !busy.current) {
        purchases.drop(id)
        setPurchase(null)
        setProblem('Your 10 minutes ran out, so the copy went back. Nothing was paid.')
      }
    }
    tick()
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [until, id])

  const { signer } = w
  const look = useCallback(async (s: Signer) => {
    setLooking(true)
    setLookProblem('')
    try {
      const mine = (await copiesIn(s.wallet)).filter((c) => c.releaseId === id)
      localStorage.setItem(SEEN, s.identityKey)
      setCopies((had) => [...mine, ...(had ?? []).filter((h) => !mine.some((m) => m.copy === h.copy))])
    } catch (e) {
      setLookProblem(say(e))
    }
    setLooking(false)
  }, [id])
  useEffect(() => {
    setCopies(null)
    if (signer && localStorage.getItem(SEEN) === signer.identityKey) void look(signer)
  }, [signer, look])

  const done = purchase?.paid ? purchase : null
  // Tell the wallet its payment went out. If that fails, the next visit tries once more.
  useEffect(() => {
    if (untold && signer?.identityKey === untold.identityKey) {
      setUntold(null)
      void finish(signer.wallet, untold).catch(() => purchases.drop(id))
    }
  }, [untold, signer, id])

  async function send(p: Purchase) {
    setStep('sending')
    try {
      const paid = await settle(p)
      setPurchase(paid)
      load()
      if (signer?.identityKey === paid.identityKey) void finish(signer.wallet, paid).catch(() => {})
    } catch (e) {
      // 410 and 402: the shop turned this payment down for good. Anything else: the same payment can be sent again.
      if (e instanceof ShopError && (e.status === 410 || e.status === 402)) {
        purchases.drop(id)
        setPurchase(null)
        setProblem(`${say(e)} If your wallet shows this payment as sent, contact the shop with transaction ${p.txid}.`)
      } else setProblem(say(e))
    }
  }

  async function run(work: () => Promise<void>) {
    if (busy.current) return
    busy.current = true
    setProblem('')
    try {
      await work()
    } catch (e) {
      setProblem(say(e))
      if (e instanceof ShopError) load() // sold out or closed since the page opened
    }
    busy.current = false
    setStep('idle')
  }

  const pay = (s: Signer, p: Purchase) => run(async () => {
    setStep('paying')
    const made = await makePayment(s.wallet, p)
    setPurchase(made)
    await send(made)
  })
  const buy = (r: FullRecord, s: Signer) => run(async () => {
    setStep('reserving')
    const held = await reserve(s, r)
    setPurchase(held)
    setStep('paying')
    const made = await makePayment(s.wallet, held)
    setPurchase(made)
    await send(made)
  })

  if (loadProblem) return <Problem action="Try again" onAction={load}>{loadProblem}</Problem>
  if (!record) return <div className="sx-album" aria-busy="true" aria-label="Loading"><div className="rs-ghost" /><div className="rs-ghost rs-ghost-t" /></div>
  if (record === 'gone')
    return (
      <div className="rs-card rs-empty">
        <h1>This record isn’t here</h1>
        <p>It may have been taken down, or the link may be wrong.</p>
        <a className="sx-btn sx-ghost" href="/records">Back to the record shop</a>
      </div>
    )

  const r = record
  const justBought = done ? boughtCopy(done, r) : null
  const all = [...(justBought ? [justBought] : []), ...(copies ?? []).filter((c) => c.copy !== justBought?.copy)]
  const held = all[Math.min(chosen, all.length - 1)] as Copy | undefined
  const total = r.tracks.reduce((n, t) => n + (t.seconds ?? 0), 0)
  const soldOut = r.status === 'on_sale' && r.copiesLeft < 1
  const p = purchase
  const otherWallet = !!(p && signer && signer.identityKey !== p.identityKey)

  return (
    <section className="sx-album">
      <div className="sx-album-art"><Sleeve cover={r.cover} title={r.title} big /></div>
      <div>
        <p className="sx-kicker">{r.kind === 'album' ? 'Album' : 'Single'} · limited run</p>
        <h1 className="goldt">{r.title}</h1>
        <p className="sx-line">{r.artist}</p>
        <div className="sx-meta">
          <span className="sx-chip">{r.tracks.length} {r.tracks.length === 1 ? 'track' : 'tracks'}{total ? ` · ${mmss(total)}` : ''}</span>
          <span className="sx-chip">{r.status === 'closed' ? 'Sales closed' : soldOut ? 'Sold out' : `${r.copiesLeft} of ${r.runSize} left`}</span>
        </div>

        {done && (
          <div className="rs-card rs-good" role="status">
            <h2>You have copy {done.quote.copy} of {done.quote.runSize}</h2>
            <p>It’s in your wallet. Play the full {r.kind === 'album' ? 'album' : 'track'} below, or any time from <a href="/records/mine">My records</a>.</p>
          </div>
        )}

        {!done && p?.rawTx && (
          <div className="rs-card" role="status">
            <h2>{step === 'sending' ? `Sending your payment for copy ${p.quote.copy}…` : `Your payment for copy ${p.quote.copy} isn’t confirmed yet`}</h2>
            {step === 'sending'
              ? <p>This takes a few seconds. Keep this page open.</p>
              : <>
                  <p>Your wallet made the payment, but the shop hasn’t confirmed it. Send the same payment again. You won’t pay twice.</p>
                  <button type="button" className="sx-btn sx-gold" onClick={() => run(() => send(p))}>Send it again</button>
                  <p className="sx-note rs-wrap">Transaction {p.txid}</p>
                </>}
          </div>
        )}

        {!done && p && !p.rawTx && (
          <div className="rs-card" role="status">
            <div className="rs-hold">
              <h2>Copy {p.quote.copy} of {p.quote.runSize} is held for you</h2>
              {left !== null && <span className="rs-clock" role="timer" aria-label="Time left">{mmss(left)}</span>}
            </div>
            <p>{usd(p.quote.priceUsdCents)}, which is {bsv(p.quote.satoshis)}. Your wallet adds a small network fee.</p>
            {step === 'paying'
              ? <button type="button" className="sx-btn sx-gold" disabled><span className="rs-spin" /> Approve it in your wallet</button>
              : otherWallet
                ? <p>This copy is held for a different wallet. Connect that one to pay.</p>
                : signer
                  ? <button type="button" className="sx-btn sx-gold" onClick={() => pay(signer, p)}>Pay for copy {p.quote.copy}</button>
                  : <button type="button" className="sx-btn sx-gold" onClick={w.connect} disabled={w.checking}>Connect bWalletX to pay</button>}
          </div>
        )}

        {!p && r.status === 'on_sale' && (
          <div className="rs-card rs-buy">
            <div className="rs-price"><b>{usd(r.priceUsdCents)}</b><span>paid in BSV</span></div>
            {soldOut
              ? <p>Every copy is taken. If someone doesn’t finish paying, their copy comes back within 10 minutes.</p>
              : signer
                ? <button type="button" className="sx-btn sx-gold" onClick={() => buy(r, signer)} disabled={step !== 'idle'}>
                    {step === 'reserving' ? <><span className="rs-spin" /> Reserving your copy…</> : 'Buy a copy'}
                  </button>
                : <button type="button" className="sx-btn sx-gold" onClick={w.connect} disabled={w.checking}>{w.checking ? 'Looking for your wallet…' : 'Connect bWalletX to buy'}</button>}
            {!soldOut && <p className="sx-note">Your wallet asks twice: once to hold a numbered copy for you, once to pay. 95% goes to the artist and 5% to the shop.</p>}
          </div>
        )}
        {!p && r.status === 'closed' && <div className="rs-card"><h2>Sales are closed</h2><p>No more copies will be sold. Everyone who has a copy can still play it.</p></div>}

        {problem && <Problem>{problem}</Problem>}

        <h2 className="rs-h">{held ? `Playing from copy ${held.copy} of ${held.runSize}` : 'Listen'}</h2>
        {all.length > 1 && (
          <label className="rs-field rs-pick">Your copies
            <select value={Math.min(chosen, all.length - 1)} onChange={(e) => setChosen(Number(e.target.value))}>
              {all.map((c, i) => <option key={c.copy} value={i}>Copy {c.copy} of {c.runSize}</option>)}
            </select>
          </label>
        )}
        {held && signer
          ? <RecordPlayer key={`copy-${held.copy}`} tracks={r.tracks} what="Full track" source={(n) => playLink(signer.wallet, held, n)} />
          : r.status === 'on_sale'
            ? <RecordPlayer key="previews" tracks={r.tracks} what="30-second preview" source={async (n) => ({ url: previewUrl(r.id, n) })} />
            : <ol className="sx-tracks rs-static">{r.tracks.map((t) => <li key={t.n}><span className="sx-tn">{t.n}</span><span className="sx-tt"><strong>{t.title}</strong></span><span className="sx-td">{t.seconds ? mmss(t.seconds) : ''}</span></li>)}</ol>}

        {!held && (
          <div className="rs-own">
            {copies && !lookProblem
              ? <p>There is no copy of this record in your wallet.</p>
              : signer
                ? <p>Have a copy? <button type="button" className="rs-link" disabled={looking} onClick={() => look(signer)}>{looking ? 'Checking your wallet…' : 'Check my wallet'}</button> to play it in full.</p>
                : <p>Have a copy? Connect your wallet to play it in full.</p>}
            {lookProblem && <Problem>{lookProblem}</Problem>}
          </div>
        )}
      </div>
    </section>
  )
}
