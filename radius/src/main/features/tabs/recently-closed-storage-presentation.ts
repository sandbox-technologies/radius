import type { BrowserShellRecentlyClosedTabEntry, BrowserShellRecentlyClosedTabGroupEntry,
  BrowserShellRecentlyClosedTabsSnapshot } from '@shared/tabs/recently-closed'
import { navigationHistoryPresentation } from '@shared/tabs/tab-session'

export function presentUndoTab(entry: BrowserShellRecentlyClosedTabEntry): BrowserShellRecentlyClosedTabEntry {
  const { nativeSessionJSON: _capture, ...summary } = entry
  return { ...summary, ...(summary.navigationHistory ? { navigationHistory: navigationHistoryPresentation(summary.navigationHistory) } : {}) }
}
export function presentUndoGroup(group: BrowserShellRecentlyClosedTabGroupEntry): BrowserShellRecentlyClosedTabGroupEntry {
  const { nativeSessionJSON: _capture, ...summary } = group
  return { ...summary, tabs: summary.tabs.map(presentUndoTab) }
}

/** UI lists retain legacy display fields, never opaque native captures. */
export function undoLedgerPresentation(snapshot: BrowserShellRecentlyClosedTabsSnapshot): BrowserShellRecentlyClosedTabsSnapshot {
  return { ...snapshot, tabs: snapshot.tabs.map(presentUndoTab), tabGroups: snapshot.tabGroups.map(presentUndoGroup),
    windows: snapshot.windows.map(entry => ({ ...entry, window: { ...entry.window,
      tabs: entry.window.tabs.map(tab => ({ ...tab,
        ...(tab.navigationHistory ? { navigationHistory: navigationHistoryPresentation(tab.navigationHistory) } : {}),
      })),
    } })),
  }
}
