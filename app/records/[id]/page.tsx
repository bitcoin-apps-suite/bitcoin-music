import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import RecordPage from '@/components/bmx/records/RecordPage'
import Shell from '@/components/bmx/records/Shell'
import { isUuid } from '@/lib/bmusic/record-copy'
import { recordShopOn } from '@/lib/bmusic/record-shop'

export const dynamic = 'force-dynamic'
export const generateMetadata = (): Metadata => (recordShopOn() ? { title: 'Record shop' } : {})

/** One record: previews, buying a copy, and full playback for whoever holds one. */
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!recordShopOn() || !isUuid(id)) notFound()
  return (
    <Shell>
      <RecordPage id={id} />
    </Shell>
  )
}
