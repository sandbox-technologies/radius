/** Radius shortcut policy only; order and split membership come from native state. */
export type PinnedTabCloseShortcutTab = { readonly tabId: number; readonly pinned: boolean }
type Node = { readonly kind: 'leaf'; readonly tabId: number } | { readonly kind: 'split'; readonly children: readonly Node[] }
function leaves(node: Node): number[] { return node.kind === 'leaf' ? [node.tabId] : node.children.flatMap(leaves) }

export function resolvePinnedTabCloseShortcutTarget(
  activeTab: PinnedTabCloseShortcutTab | null | undefined,
  tabs: readonly PinnedTabCloseShortcutTab[],
  layout: { readonly slots: readonly { readonly root: Node }[] },
): number | null | undefined {
  if (!activeTab?.pinned) return undefined
  const slot = layout.slots.map(slot => leaves(slot.root)).find(ids => ids.includes(activeTab.tabId))
  if (slot && slot.length > 1) return undefined
  const index = tabs.findIndex(tab => tab.tabId === activeTab.tabId)
  return index < 0 ? tabs[0]?.tabId ?? null : tabs[index + 1]?.tabId ?? tabs[index - 1]?.tabId ?? null
}
