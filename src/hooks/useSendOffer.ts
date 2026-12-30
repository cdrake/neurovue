import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { StatusTone } from '../domain/desktop'

// A Mac offering a file over the network (Send to iPad; see
// src-tauri/src/receive.rs). Nothing is uploaded until the person accepts;
// an accepted file then opens like any other received one.

export interface SendOffer {
  id: string
  name: string
  from: string
  size: number
  /** Digits the sender shows too; a match means no one sits in between. */
  code: string
  /** The sender's IP, as this device saw it. */
  address: string
}

const OFFER_EVENT = 'neurovue-send-offered'
const OFFER_CLOSED_EVENT = 'neurovue-send-offer-closed'
const LOST_EVENT = 'neurovue-send-lost'

const lostMessage = ({ name, from }: SendOffer): string =>
  `${name} didn't arrive from ${from}. Ask for it to be sent again.`

/**
 * The offer waiting for an answer, if any, and how to answer it. `lastFrom`
 * is who sent the last accepted file, where a drawing goes back to.
 */
export function useSendOffer(
  enabled: boolean,
  setStatus: (message: string, tone: StatusTone) => void,
): {
  offer: SendOffer | null
  answer: (accept: boolean) => void
  lastFrom: string | null
} {
  const [offer, setOffer] = useState<SendOffer | null>(null)
  const [lastFrom, setLastFrom] = useState<string | null>(null)

  const acceptedRef = useRef<SendOffer | null>(null)

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    const unlisteners: Array<() => void> = []
    const subscriptions = [
      listen<SendOffer>(OFFER_EVENT, (event) => setOffer(event.payload)),
      // Answered, timed out, or the Mac gave up.
      listen<string>(OFFER_CLOSED_EVENT, (event) =>
        setOffer((current) => (current?.id === event.payload ? null : current)),
      ),
      // Only the last one accepted: a retry may have brought an earlier one.
      listen<string>(LOST_EVENT, (event) => {
        const lost = acceptedRef.current
        if (lost?.id === event.payload) setStatus(lostMessage(lost), 'error')
      }),
    ]
    for (const subscription of subscriptions) {
      void subscription
        .then((unlisten) => {
          if (cancelled) unlisten()
          else unlisteners.push(unlisten)
        })
        .catch(() => {})
    }
    return () => {
      cancelled = true
      for (const unlisten of unlisteners) unlisten()
    }
  }, [enabled, setStatus])

  const answer = useCallback(
    (accept: boolean) => {
      if (!offer) return
      setOffer(null)
      if (accept) {
        acceptedRef.current = offer
        setLastFrom(offer.from)
      }
      void invoke<boolean>('answer_send_offer', { id: offer.id, accept })
        .catch(() => false)
        .then((taken) => {
          if (!accept) return
          // Nothing arrives until the sender confirms too.
          if (taken)
            setStatus(
              `Confirm the code on ${offer.from} to receive ${offer.name}…`,
              'action',
            )
          else setStatus(lostMessage(offer), 'error')
        })
    },
    [offer, setStatus],
  )

  return { offer, answer, lastFrom }
}
