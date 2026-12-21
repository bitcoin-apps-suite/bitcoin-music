'use client'

import { useCallback, useEffect, useState } from 'react'
import type { Signer, Wallet } from '@/lib/bmusic/record-client'

/**
 * The wallet the header's own Connect button connected (public/bwx-connect.js). This only listens to it: there is one
 * wallet connection on the site.
 */
type Library = { discoverBwalletX(ms: number): Promise<{ wallet: Wallet } | null>; restorePairing?(): Promise<Wallet | null> }
declare global {
  interface Window { bWalletXConnect?: Library }
}
const STORE = 'bwx:connected'
const storedKey = () => {
  try {
    return localStorage.getItem(STORE)
  } catch {
    return null
  }
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** A wallet in this browser, or the phone this browser was paired with. */
async function findWallet(): Promise<Wallet | null> {
  for (let i = 0; i < 50 && !window.bWalletXConnect; i++) await wait(200)
  const C = window.bWalletXConnect
  if (!C) return null
  return (await C.discoverBwalletX(1500))?.wallet ?? (await C.restorePairing?.()) ?? null
}

export function useWallet() {
  const [signer, setSigner] = useState<Signer | null>(null)
  const [checking, setChecking] = useState(true)

  useEffect(() => {
    let live = true
    let answered = false
    const set = (s: Signer | null) => {
      if (!live) return
      answered = true
      setSigner(s)
      setChecking(false)
    }
    const connected = async (e: Event) => {
      const { identityKey, wallet } = (e as CustomEvent<{ identityKey: string; wallet?: Wallet }>).detail
      const w = wallet ?? (await findWallet().catch(() => null))
      set(w ? { wallet: w, identityKey } : null)
    }
    const gone = () => set(null)
    document.addEventListener('bwalletx:connected', connected)
    document.addEventListener('bwalletx:disconnected', gone)
    // The header reconnects a wallet in this browser by itself. A paired phone it leaves alone, so look for that here.
    if (!storedKey()) setChecking(false)
    else
      void findWallet().catch(() => null).then(async (wallet) => {
        await wait(400)
        const identityKey = storedKey()
        if (!answered) set(wallet && identityKey ? { wallet, identityKey } : null)
      })
    return () => {
      live = false
      document.removeEventListener('bwalletx:connected', connected)
      document.removeEventListener('bwalletx:disconnected', gone)
    }
  }, [])

  /** Press the header's button (Connect, or Get bWalletX when this browser has no wallet). */
  const connect = useCallback(() => document.querySelector<HTMLElement>('[data-bwx-connect] button, [data-bwx-connect] a')?.click(), [])
  return { signer, checking, connect }
}
