/** Complete native state keeps these fixtures compatible with fork typings. */
export function observedTabState(patch: Partial<ElectronWebContentsObservedState> & { id: number }): ElectronWebContentsObservedState & { id: number } {
  return {
    ready: true, loading: false, loadProgress: 0, canGoBack: false, canGoForward: false,
    devToolsOpened: false, browserTabId: patch.id, openerTabId: -1, browserWindowId: 1,
    pinned: false, highlighted: false, groupId: -1, frozen: false, discarded: false,
    needsAttention: false, autoDiscardable: true, boundToViewport: false,
    viewportVisible: false, pageVisible: false, lifecycleVisibility: 'hidden',
    url: 'about:blank', title: '', audible: false, muted: false, favicons: [],
    themeColor: null, topEdgeColor: null, ...patch,
  }
}
