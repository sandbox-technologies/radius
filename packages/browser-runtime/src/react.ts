import { useCallback, useSyncExternalStore } from 'react'
import type { BrowserWindowSnapshot } from './contracts'

export interface WindowSnapshotStore {
  getSnapshot(): BrowserWindowSnapshot
  subscribe(listener: () => void): () => void
}

/** The window entry owns connection/lifetime. React owns only this subscription. */
export function useWindowSnapshot(store: WindowSnapshotStore): BrowserWindowSnapshot {
  const subscribe = useCallback((listener: () => void) => store.subscribe(listener), [store])
  const getSnapshot = useCallback(() => store.getSnapshot(), [store])
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
