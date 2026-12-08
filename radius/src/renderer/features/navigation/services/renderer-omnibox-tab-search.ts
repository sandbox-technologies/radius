import { createTabSearchSubactions as createSharedTabSearchSubactions } from '@shared/navigation/omnibox/tab-search'
import type { NativeBrowserShellTabsSourceSnapshot } from '@renderer/features/native-shell/native-browser-shell-tabs-source'
import { applyTabSearchPopoverResponse, buildTabSearchPopoverEntries } from '@renderer/features/tabs/lib/tab-search-menu'

export { combineOmniboxSubactions, tabSearchAction } from '@shared/navigation/omnibox/tab-search'

/** Compatibility adapter; all query/result ownership lives in the shared policy. */
export function createTabSearchSubactions(promptId: string, host: Omit<Parameters<typeof createSharedTabSearchSubactions>[1], 'readEntries' | 'perform'> & {
  readTabs(): Pick<NativeBrowserShellTabsSourceSnapshot, 'tabs' | 'activeTabId' | 'setActiveTab' | 'addTab' | 'restoreRecentlyClosedEntry'>
}) {
  return createSharedTabSearchSubactions(promptId, {
    ...host,
    readEntries: () => { const state = host.readTabs(); return buildTabSearchPopoverEntries(state.tabs, state.activeTabId) },
    perform: response => {
      const state = host.readTabs()
      return applyTabSearchPopoverResponse(response, {
        selectTab: id => state.setActiveTab(id, { focus: 'page', forceFocus: true }),
        addTab: url => state.addTab(url), restoreRecentlyClosedEntry: entry => state.restoreRecentlyClosedEntry(entry),
      })
    },
  })
}
