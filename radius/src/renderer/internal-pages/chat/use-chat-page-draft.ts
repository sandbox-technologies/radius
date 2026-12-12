import { useCallback, useEffect, useState } from 'react'
import { DRAFT_INPUT_PERSIST_DELAY_MS } from '@renderer/features/chat/host/hooks/draft-input-persistence'
import { createExternalStore } from '@renderer/shared/state/create-external-store'
import { saveChatPageState } from './chat-page-state'

// One store per mounted page. The composer subscribes, while send/queue
// callbacks can read the latest text even before the next React commit.
function createPageDraft() {
  const text = createExternalStore({ initial: '' })
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: (() => void) | undefined

  function flush() {
    clearTimeout(timer)
    timer = undefined
    const write = pending
    pending = undefined
    write?.()
  }

  return {
    getSnapshot: text.getSnapshot,
    subscribe: text.subscribe,
    flush,
    restore(value: string) {
      flush()
      text.setState(value)
    },
    edit(value: string, persist: (() => void) | undefined) {
      text.setState(value)
      clearTimeout(timer)
      pending = persist
      // A successful send or an explicit clear must invalidate a pending
      // nonempty write before the tab can be closed or restored.
      if (!value) flush()
      else if (pending) timer = setTimeout(flush, DRAFT_INPUT_PERSIST_DELAY_MS)
    },
  }
}

export function useChatPageDraft(
  chatId: string | null,
  surfaceId: string | null,
  post: (command: { type: 'set-draft'; chatId: string; value: string }) => void,
) {
  const [draft] = useState(createPageDraft)
  const edit = useCallback((value: string) => {
    // Capture the destination with the edit. A route replacement cannot
    // redirect an outstanding write into the next conversation.
    draft.edit(value, chatId ? () => {
      saveChatPageState(chatId, { composer: { draft: value } }, surfaceId)
      // The host's legacy draft slot is conversation-wide.
      if (!surfaceId) post({ type: 'set-draft', chatId, value })
    } : undefined)
  }, [chatId, draft, post, surfaceId])

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.hidden) draft.flush()
    }
    window.addEventListener('pagehide', draft.flush)
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      window.removeEventListener('pagehide', draft.flush)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      draft.flush()
    }
  }, [chatId, draft, surfaceId])

  return { draft, edit }
}
