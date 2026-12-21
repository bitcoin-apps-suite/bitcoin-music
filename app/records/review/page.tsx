import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import Review from '@/components/bmx/records/Review'
import Shell from '@/components/bmx/records/Shell'
import { recordShopOn } from '@/lib/bmusic/record-shop'

export const dynamic = 'force-dynamic'
export const generateMetadata = (): Metadata => (recordShopOn() ? { title: 'Review', robots: { index: false, follow: false } } : {})

/** For reviewers. Nothing links here: the shop's owner gives them the address. */
export default function Page() {
  if (!recordShopOn()) notFound()
  return (
    <Shell title="Review" narrow>
      <Review />
    </Shell>
  )
}
