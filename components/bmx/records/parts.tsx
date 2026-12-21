'use client'

import { useState, type ReactNode } from 'react'
import { cleanUrl } from '@/lib/bmusic/record-copy'
import type { useWallet } from './useWallet'

export const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`
export const bsv = (sats: number) => `${(sats / 1e8).toFixed(8).replace(/0+$/, '').replace(/\.$/, '')} BSV`

/** The store's sleeve, for a cover link someone else typed: https only, no referrer, and a plain sleeve if it won't load. */
export function Sleeve({ cover, title, badge, big }: { cover: unknown; title: string; badge?: ReactNode; big?: boolean }) {
  const src = cleanUrl(cover)
  const [broken, setBroken] = useState<string | null>(null)
  return (
    <div className="sx-case">
      <div className="sx-case-win">
        {src && src !== broken
          ? <img src={src} alt={`${title} cover`} loading={big ? 'eager' : 'lazy'} referrerPolicy="no-referrer" onError={() => setBroken(src)} />
          : <div className="rs-blank" aria-hidden="true">{Array.from(title)[0]?.toUpperCase() ?? '?'}</div>}
        {badge && <div className="sx-case-badge">{badge}</div>}
      </div>
    </div>
  )
}

/** The same picture, small. */
export function Thumb({ cover, title }: { cover: unknown; title: string }) {
  const src = cleanUrl(cover)
  const [broken, setBroken] = useState(false)
  return src && !broken
    ? <img className="rs-thumb" src={src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} />
    : <span className="rs-thumb rs-blank" aria-hidden="true">{Array.from(title)[0]?.toUpperCase() ?? '?'}</span>
}

export function RecordsNav({ at }: { at?: 'shop' | 'mine' | 'new' }) {
  const links = [['shop', '/records', 'Record shop'], ['mine', '/records/mine', 'My records'], ['new', '/records/new', 'Release a record']] as const
  return (
    <nav className="rs-nav" aria-label="Record shop">
      {links.map(([id, href, text]) => <a key={id} href={href} aria-current={at === id ? 'page' : undefined}>{text}</a>)}
    </nav>
  )
}

/** What went wrong and what to do about it. */
export function Problem({ children, action, onAction }: { children: ReactNode; action?: string; onAction?: () => void }) {
  return (
    <div className="rs-problem" role="alert">
      <span>{children}</span>
      {action && <button type="button" className="rs-small" onClick={onAction}>{action}</button>}
    </div>
  )
}

export function Connect({ w, children }: { w: ReturnType<typeof useWallet>; children: ReactNode }) {
  return (
    <div className="rs-card">
      <h2>Connect your wallet</h2>
      <p>{children}</p>
      <button type="button" className="sx-btn sx-gold" onClick={w.connect} disabled={w.checking}>{w.checking ? 'Looking for your wallet…' : 'Connect bWalletX'}</button>
    </div>
  )
}
