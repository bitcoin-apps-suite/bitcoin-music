import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import NewRelease from '@/components/bmx/records/NewRelease'
import Shell from '@/components/bmx/records/Shell'
import { recordShopOn } from '@/lib/bmusic/record-shop'

export const dynamic = 'force-dynamic'
export const generateMetadata = (): Metadata => (recordShopOn() ? { title: 'Release a record', robots: { index: false, follow: false } } : {})

/** An artist makes a release, uploads the music and sends it for review. ?draft=<id> carries on with one. */
export default function Page() {
  if (!recordShopOn()) notFound()
  return (
    <Shell at="new" title="Release a record" line="Sell a track or an album as a limited run of numbered copies." narrow>
      <NewRelease />
    </Shell>
  )
}
