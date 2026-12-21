import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import Mine from '@/components/bmx/records/Mine'
import Shell from '@/components/bmx/records/Shell'
import { recordShopOn } from '@/lib/bmusic/record-shop'

export const dynamic = 'force-dynamic'
export const generateMetadata = (): Metadata => (recordShopOn() ? { title: 'My records', robots: { index: false, follow: false } } : {})

/** The copies a wallet holds, and an artist's own releases. */
export default function Page() {
  if (!recordShopOn()) notFound()
  return (
    <Shell at="mine" title="My records" narrow>
      <Mine />
    </Shell>
  )
}
