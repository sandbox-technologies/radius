import { normalizeChatReadingPosition, type ChatReadingPosition } from '@inspector/chat-ui'
import React from 'react'

const UNBOUND_KEY = 'unbound-chat'

/** Separate, bounded metadata: scrolling must never serialize draft text,
 * attachment records or the full conversation. One key per surface + route. */
export function createChatReadingPosition(chatId: string | null, surfaceId: string | null) {
  const key = chatId ? `browser-shell.chat.reading.v1:${encodeURIComponent(JSON.stringify([surfaceId, chatId]))}` : null
  let initial: ChatReadingPosition | null = null
  try {
    if (key) initial = normalizeChatReadingPosition(JSON.parse(window.localStorage.getItem(key) ?? 'null'))
  } catch { /* Unavailable storage must not block the page. */ }
  let serialized = initial ? JSON.stringify(initial) : ''
  return { key: key ?? UNBOUND_KEY, initial, onChange(position: ChatReadingPosition) {
    if (!key) return
    const next = JSON.stringify(position)
    if (next === serialized) return
    try { window.localStorage.setItem(key, next); serialized = next } catch { /* Best effort. */ }
  } }
}

/** Remount the transcript for each surface + route, except when a new chat
 * receives the id of the message it just sent: that is the same conversation,
 * and remounting it would replay the Thinking entrance. */
export function useChatReadingPosition({ chatId, surfaceId, isStartingChat, acceptedStartChatId }: {
  chatId: string | null
  surfaceId: string | null
  isStartingChat: boolean
  acceptedStartChatId: string | null
}) {
  const readingPosition = React.useMemo(() => createChatReadingPosition(chatId, surfaceId), [chatId, surfaceId])
  const [mounted, setMounted] = React.useState({ positionKey: readingPosition.key, transcriptKey: 0 })
  if (mounted.positionKey !== readingPosition.key) {
    // A host snapshot can bind the id before the start result reports it. A
    // saved turn means the id belongs to an existing chat that must restore it.
    const isFirstSubmit = mounted.positionKey === UNBOUND_KEY && readingPosition.initial?.kind !== 'turn'
      && (isStartingChat || acceptedStartChatId === chatId)
    setMounted({
      positionKey: readingPosition.key,
      transcriptKey: isFirstSubmit ? mounted.transcriptKey : mounted.transcriptKey + 1,
    })
  }
  return { readingPosition, transcriptKey: mounted.transcriptKey }
}
