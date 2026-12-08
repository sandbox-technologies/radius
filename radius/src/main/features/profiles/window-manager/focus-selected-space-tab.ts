interface SpaceFocusWindow {
  // Supplied by the companion fork; not yet declared in the pinned package.
  getActiveBrowserTabId?(): number | null
  getBrowserTab(id: number): { focused?: boolean; webContentsHandleId?: number } | null
  focusBrowserTabViewport(handleId: number, options: { preserveWindowActivation: true }): boolean
}

export function focusSelectedSpaceTab(window: SpaceFocusWindow): void {
  if (typeof window.getActiveBrowserTabId !== 'function') {
    throw Error('Space focus requires the native active tab identity API')
  }
  // `active` means visible in a split. Only activeTabId is singular.
  const id = window.getActiveBrowserTabId()
  if (id === null) return
  if (!Number.isSafeInteger(id) || id <= 0) throw Error('Invalid native active tab identity')
  const tab = window.getBrowserTab(id)
  if (tab?.focused !== true || typeof tab.webContentsHandleId !== 'number') return
  window.focusBrowserTabViewport(tab.webContentsHandleId, { preserveWindowActivation: true })
}
