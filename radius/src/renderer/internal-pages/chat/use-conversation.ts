import * as React from 'react'
import { boundConversation, subscribeBinding } from './conversation-store'

export function useConversation(id: string | null) {
  const store = React.useSyncExternalStore(subscribeBinding, () => boundConversation(id))
  const value = React.useSyncExternalStore(store.subscribe, store.getSnapshot)
  return { ...value, loadEarlier: store.loadEarlier }
}
