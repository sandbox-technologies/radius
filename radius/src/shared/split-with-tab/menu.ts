import { getBrowserTabChromeTitle, type BrowserTabChromeTitleLike } from '../tabs/browser-tab-title'
import type { SplitWithTabMenuCommand } from './contracts'

export type SplitMenuTab = BrowserTabChromeTitleLike & { tabId: number; favicons?: readonly string[]; url?: string | null }
export type SplitWithTabMenuEntry = { active: false; faviconDataUri: string | null; tabId: number; title: string; url: string }
export type SplitWithTabMenuSlot = { leaves: readonly { tabId: number }[] }

export function splitTabIdsForSourceTab(sourceTabId: number, slots: readonly SplitWithTabMenuSlot[]): ReadonlySet<number> {
  const slot = slots.find(slot => slot.leaves.some(leaf => leaf.tabId === sourceTabId))
  return new Set(slot?.leaves.map(leaf => leaf.tabId) ?? [sourceTabId])
}

export function buildSplitWithTabMenuCommands(sourceTabId: number | null, visibleTabIds: readonly number[] | undefined): SplitWithTabMenuCommand[] {
  const ids = visibleTabIds && sourceTabId !== null && visibleTabIds.includes(sourceTabId)
    ? visibleTabIds : sourceTabId === null ? [] : [sourceTabId]
  const index = sourceTabId === null ? -1 : ids.indexOf(sourceTabId)
  const split = ids.length > 1 && index >= 0
  return [
    ...(split ? [{ action: 'move-tab-left', label: 'Move Left', enabled: index > 0 } as const,
      { action: 'move-tab-right', label: 'Move Right', enabled: index < ids.length - 1 } as const] : []),
    { action: 'new-tab', label: 'New Tab', separatorBefore: split },
    { action: 'add-right-split', label: 'Add Right Split', separatorBefore: true },
    { action: 'add-left-split', label: 'Add Left Split' },
    ...(split ? [{ action: 'separate-tab-from-split', label: 'Separate Tab from Split', separatorBefore: true } as const] : []),
  ]
}

export function buildSplitWithTabMenuEntries(sourceTabId: number, tabs: readonly SplitMenuTab[],
  favicon: (value?: string) => string | null | undefined,
  excludedTabIds: ReadonlySet<number> | readonly number[] = [sourceTabId]): SplitWithTabMenuEntry[] {
  const excluded = new Set(excludedTabIds)
  return tabs.filter(tab => !excluded.has(tab.tabId)).map(tab => ({ tabId: tab.tabId,
    title: getBrowserTabChromeTitle(tab), url: tab.url || '', faviconDataUri: favicon(tab.favicons?.[0]) ?? null, active: false }))
}
