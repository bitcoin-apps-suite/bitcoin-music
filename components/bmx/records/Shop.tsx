'use client'

import { useCallback, useEffect, useState } from 'react'
import { catalogue, say, type ShopRecord } from '@/lib/bmusic/record-client'
import { Problem, Sleeve, usd } from './parts'

export default function Shop() {
  const [records, setRecords] = useState<ShopRecord[] | null>(null)
  const [problem, setProblem] = useState('')
  const load = useCallback(() => {
    setProblem('')
    catalogue().then(setRecords).catch((e) => setProblem(say(e)))
  }, [])
  useEffect(load, [load])

  if (problem) return <Problem action="Try again" onAction={load}>{problem}</Problem>
  if (!records) return <div className="rs-shelf" aria-busy="true" aria-label="Loading records">{[0, 1, 2].map((i) => <div key={i} className="rs-ghost" />)}</div>
  if (!records.length)
    return (
      <div className="rs-card rs-empty">
        <h2>No records on sale yet</h2>
        <p>When an artist puts one out, it appears here.</p>
        <a className="sx-btn sx-ghost" href="/records/new">Release a record</a>
      </div>
    )
  return (
    <div className="rs-shelf">
      {records.map((r) => (
        <a key={r.id} className="sx-item" href={`/records/${encodeURIComponent(r.id)}`}>
          <Sleeve cover={r.cover} title={r.title} badge={r.copiesLeft < 1 ? <span className="sx-chip">Sold out</span> : null} />
          <div className="rs-item-t"><strong>{r.title}</strong><span>{r.artist}</span></div>
          <div className="rs-item-p"><b>{usd(r.priceUsdCents)}</b><span>{r.copiesLeft < 1 ? `All ${r.runSize} sold` : `${r.copiesLeft} of ${r.runSize} left`}</span></div>
        </a>
      ))}
    </div>
  )
}
