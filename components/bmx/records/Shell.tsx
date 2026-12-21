import type { ReactNode } from 'react'
import { StoreFoot, StoreTop } from '@/components/bmx/Store'
import { RecordsNav } from './parts'
import '@/app/store.css'
import './records.css'

/** The store's own shell around every record shop page. */
export default function Shell({ at, title, line, narrow, children }: { at?: 'shop' | 'mine' | 'new'; title?: string; line?: string; narrow?: boolean; children: ReactNode }) {
  return (
    <main className="sx rs">
      <StoreTop />
      <div className={`sx-wrap${narrow ? ' rs-narrow' : ''}`}>
        <RecordsNav at={at} />
        {title && <header className="rs-head"><h1>{title}</h1>{line && <p>{line}</p>}</header>}
        {children}
      </div>
      <StoreFoot />
    </main>
  )
}
