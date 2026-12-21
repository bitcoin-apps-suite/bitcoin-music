import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import Shop from '@/components/bmx/records/Shop'
import Shell from '@/components/bmx/records/Shell'
import { recordShopOn } from '@/lib/bmusic/record-shop'

export const dynamic = 'force-dynamic'
export const generateMetadata = (): Metadata => (recordShopOn() ? { title: 'Record shop', description: 'Albums and tracks as limited runs, in numbered copies.' } : {})

/** Every record on sale. */
export default function Page() {
  if (!recordShopOn()) notFound()
  return (
    <Shell at="shop" title="Record shop" line="Albums and tracks as limited runs. Each copy is numbered, sits in your own wallet, and plays in full.">
      <Shop />
    </Shell>
  )
}
