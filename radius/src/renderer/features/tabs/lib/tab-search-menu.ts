import type {
  TabSearchPopoverEntry,
  TabSearchPopoverShowResponse,
  TabSearchRecentlyClosedEntry,
} from '@shared/tab-search/contracts'
import {
  type BrowserShellRecentlyClosedEntryType,
  type BrowserShellRecentlyClosedTabsSnapshot,
} from '@shared/tabs/recently-closed'
import {
  CHROME_BOOKMARKS_URL,
  CHROME_HISTORY_URL,
} from '@shared/internal-pages/urls'
import {
  ensureFaviconDataUri,
  getCachedFaviconDataUri,
} from '@renderer/shared/lib/favicon-cache'
import { getBrowserTabChromeTitle, type BrowserTabChromeTitleLike } from '@shared/tabs/browser-tab-title'
import { recentlyClosedSearchEntries } from '@shared/navigation/omnibox/tab-search'

type TabSearchTabLike = BrowserTabChromeTitleLike & { favicons: readonly string[]; tabId: number }

const TAB_SEARCH_RECENTLY_CLOSED_LIMIT = 14

export async function prefetchTabSearchFavicons(tabs: readonly TabSearchTabLike[]): Promise<void> {
  await Promise.all(tabs.map((tab) => ensureFaviconDataUri(tab.favicons[0])))
}

export function buildTabSearchPopoverEntries(
  tabs: readonly TabSearchTabLike[],
  activeTabId: number | null,
): TabSearchPopoverEntry[] {
  return tabs.map((tab) => ({
    tabId: tab.tabId,
    title: getBrowserTabChromeTitle(tab),
    url: tab.url || '',
    faviconDataUri: getCachedFaviconDataUri(tab.favicons[0]) ?? null,
    active: tab.tabId === activeTabId,
  }))
}

export async function loadTabSearchRecentlyClosedEntries(): Promise<TabSearchRecentlyClosedEntry[]> {
  try {
    const snapshot: BrowserShellRecentlyClosedTabsSnapshot =
      await window.browserShell.listRecentlyClosedTabs({
        maxEntries: TAB_SEARCH_RECENTLY_CLOSED_LIMIT,
      })
    return recentlyClosedSearchEntries(snapshot)
  } catch (error) {
    console.warn('[browser-shell] failed to load tab-search recently closed entries', error)
    return []
  }
}

export async function applyTabSearchPopoverResponse(
  response: TabSearchPopoverShowResponse,
  handlers: {
    addTab: (url?: string) => Promise<unknown> | unknown
    restoreRecentlyClosedEntry?: (
      target: { id: string; type?: BrowserShellRecentlyClosedEntryType },
    ) => Promise<unknown> | unknown
    selectTab: (tabId: number) => Promise<unknown> | unknown
  },
): Promise<void> {
  if (response.action === 'select' && typeof response.tabId === 'number') {
    await handlers.selectTab(response.tabId)
    return
  }

  if (response.action === 'new-tab') {
    await handlers.addTab()
    return
  }

  if (response.action === 'restore-recently-closed') {
    const id = response.recentlyClosedEntryId
    const type = response.recentlyClosedEntryType
    if (id && type && handlers.restoreRecentlyClosedEntry) {
      await handlers.restoreRecentlyClosedEntry({ id, type })
    }
    return
  }

  if (response.action === 'open-history') {
    await handlers.addTab(CHROME_HISTORY_URL)
    return
  }

  if (response.action === 'open-bookmarks') {
    await handlers.addTab(CHROME_BOOKMARKS_URL)
  }
}
