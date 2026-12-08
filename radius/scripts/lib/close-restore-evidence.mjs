/** Shortcut-owned closes emit a notification; renderer-owned commands return an accepted receipt. */
export function closeRestoreEvidence({ tabId, recordedToken, mainCommit, events, restoredMode }) {
  const receipt = [...events].reverse().find(event => event?.name === 'tabManager.closeActiveTab.nativeFastRequest'
    && event.detail?.closedTabIds?.includes(tabId))?.detail
  const hasToken = typeof recordedToken === 'string' && recordedToken.length > 0
  const transport = mainCommit ? 'main-shortcut' : receipt?.transport ?? null
  if (mainCommit) {
    const request = mainCommit?.request
    const requested = typeof request?.restoreToken === 'string' && request.restoreToken.length > 0
    return { transport, requested, consistent: request?.tabId === tabId && hasToken === requested
      && (!hasToken || request.restoreToken === recordedToken) }
  }
  if (transport === 'renderer-mojo' || transport === 'browser-window-ipc') {
    const requested = receipt.restoreTokenRequested
    return { transport, requested: requested === true,
      consistent: typeof requested === 'boolean' && requested === hasToken
        && (hasToken ? restoredMode === 'live' : restoredMode !== 'live') }
  }
  return { transport, requested: false, consistent: false }
}
