import type { BrowserTabLayoutNode, BrowserWindowCommand, BrowserWindowModel } from '@inspector/browser-runtime'

const leaves = (node: BrowserTabLayoutNode): Array<{ id: string; tabId: number }> =>
  node.kind === 'leaf' ? [node] : node.children.flatMap(leaves)

/** A picker owns only its captured, unused native blank pane. Never remove a
 * navigated, moved, regrouped or replaced destination when a late prompt ends. */
export function captureWindowSplitPlaceholder(port: {
  read(): BrowserWindowModel
  authorized(): boolean
  execute(command: BrowserWindowCommand): Promise<unknown>
  focus?(tabId: number): void
}, tabId: number, anchorTabId: number): () => Promise<void> {
  const initial = port.read(), tab = initial.states.find(tab => tab.id === tabId)
  const slot = initial.layout.slots.find(slot => slot.root.kind === 'split'
    && leaves(slot.root).some(leaf => leaf.tabId === tabId)
    && leaves(slot.root).some(leaf => leaf.tabId === anchorTabId))
  const cell = slot && leaves(slot.root).find(leaf => leaf.tabId === tabId)
  if (!tab || tab.url !== 'about:blank' || !slot || !cell || tabId === anchorTabId) {
    throw Error('The split picker requires its original blank companion')
  }
  let finished = false
  return async () => {
    if (finished || !port.authorized()) return
    finished = true
    const model = port.read(), current = model.states.find(tab => tab.id === tabId)
    const currentSlot = model.layout.slots.find(candidate => candidate.id === slot.id)
    if (!current || current.url !== 'about:blank' || current.canGoBack || current.canGoForward
      || current.groupId !== tab.groupId || Boolean(current.pinned) !== Boolean(tab.pinned)
      || !currentSlot || currentSlot.root.kind !== 'split'
      || !leaves(currentSlot.root).some(leaf => leaf.id === cell.id && leaf.tabId === tabId)
      || !leaves(currentSlot.root).some(leaf => leaf.tabId === anchorTabId)) return
    const restoreFocus = model.activeTabId === tabId
    const result = await port.execute({ type: 'close-tabs', tabIds: [tabId], expectedRevision: model.revision }) as {
      closedTabIds?: number[]; activeTabId?: number
    }
    if (!result.closedTabIds?.includes(tabId)) throw Error('The unused split pane could not be closed')
    if (restoreFocus && port.authorized() && result.activeTabId === anchorTabId
      && port.read().activeTabId === anchorTabId) port.focus?.(anchorTabId)
  }
}
