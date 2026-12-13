/**
 * Best-effort per-tab destroy hooks for renderer state keyed by
 * `browserTabId`. Surfaces that persist UI state past their own unmount
 * (terminal docks, pty session ownership) register a cleanup
 * here so the state dies with the tab instead of leaking for the
 * window's lifetime.
 *
 * Cleanups are deduped by `cleanupKey`, so hooks can re-register on
 * every mount without stacking duplicate callbacks. Listening on the
 * handle's `destroyed` event (rather than TabManager detach) means a
 * tab torn out to another window does NOT fire cleanups — only an
 * actual webContents teardown does.
 */

interface TabDestroyedEntry {
  cleanups: Map<string, () => void>
  dispose: () => void
}

const entriesByTabId = new Map<number, TabDestroyedEntry>()

export function registerTabDestroyedCleanup(
  tabId: number,
  cleanupKey: string,
  cleanup: () => void,
): void {
  const existing = entriesByTabId.get(tabId)
  if (existing) {
    existing.cleanups.set(cleanupKey, cleanup)
    return
  }

  const fromId = typeof window === 'undefined' ? undefined : window.webContents?.fromId
  if (!fromId) return
  // This registry needs stable handle identity plus the global `destroyed`
  // dispatch only. A default fromId lookup hydrates browser-tab, media, and
  // document state synchronously; callers register every projected tab after
  // a create/close, turning one passive effect into O(tab count) sync IPC.
  // Native snapshots/event streams already own state hydration, so keep this
  // listener-only lookup completely off the mutation-to-frame path.
  const handle = fromId(tabId, {
    hydrate: false,
    initialHydration: 'none',
  })
  if (!handle || handle.isDestroyed) {
    // The tab is already gone; run the cleanup now rather than never.
    cleanup()
    return
  }

  const onDestroyed = () => {
    runTabDestroyedCleanups(tabId)
  }
  handle.addEventListener('destroyed', onDestroyed)
  entriesByTabId.set(tabId, {
    cleanups: new Map([[cleanupKey, cleanup]]),
    dispose: () => handle.removeEventListener('destroyed', onDestroyed),
  })
}

export function unregisterTabDestroyedCleanup(
  tabId: number,
  cleanupKey: string,
): void {
  const entry = entriesByTabId.get(tabId)
  if (!entry) return
  entry.cleanups.delete(cleanupKey)
  if (entry.cleanups.size > 0) return
  entriesByTabId.delete(tabId)
  entry.dispose()
}

export function runTabDestroyedCleanups(tabId: number): void {
  const entry = entriesByTabId.get(tabId)
  if (!entry) return
  entriesByTabId.delete(tabId)
  entry.dispose()
  for (const cleanup of entry.cleanups.values()) {
    try {
      cleanup()
    } catch (error) {
      console.error('[tab-destroyed-cleanup] cleanup threw', error)
    }
  }
}
