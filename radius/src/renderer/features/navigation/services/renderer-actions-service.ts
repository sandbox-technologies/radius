import type { ActionsConfiguration } from '@shared/actions/contracts'
import { TAB_SEARCH_SUBACTION } from '@shared/actions/contracts'
import type { BrowserKeybindingsSnapshot, BrowserShortcutId } from '@shared/shortcuts/contracts'
import { buildActionCatalog } from '@shared/actions/catalog'
import { rendererNativeBrowserShellTabsBridgeStore } from '@renderer/features/native-shell/native-browser-shell-tabs-bridge'
import { rendererProfilesStore } from '@renderer/features/profiles/state/renderer-profiles-store'
import { settingsPreferencesStore } from '@renderer/features/settings/state/settings-preferences-store'
import { rendererBrowserShortcutRegistry } from '@renderer/lib/shortcuts/renderer-browser-shortcut-registry'
import { rendererTabContentRuntimeService } from '@renderer/features/tabs/runtime/renderer-tab-content-runtime-service'
import { omnibarDefaultActionContext, performOmnibarDefaultAction } from './renderer-omnibox-default-actions'
import { NEWTAB_URL } from '@shared/internal-pages/urls'
import { rendererActionContext } from './renderer-action-context'
import type { OmnibarOverlayShowRequest, OmnibarOverlaySuggestion } from '@shared/omnibar-overlay/contracts'
import { filePickerAction, openFilePickerWorkspaces } from './renderer-omnibox-subactions'
import { tabSearchAction } from './renderer-omnibox-tab-search'
import { rendererChatShellService } from '@renderer/features/chat/host/renderer-chat-shell-service'
import { rendererChatConversationService } from '@renderer/features/chat/host/renderer-chat-conversation-service'
import { browserShellTabExtrasStore } from '@renderer/features/tabs/state/tab-extras-store'
import { getMainWindowClient, isMainOwnedWindow } from '@renderer/browser-runtime/window-session'

const recent: string[] = []
let hasRecentlyClosed = false

export function readActionsConfiguration(): ActionsConfiguration {
  return settingsPreferencesStore.getSnapshot().preferences.actionsConfiguration as ActionsConfiguration ?? {}
}

export function readOpenFilePickerWorkspaces() {
  const state = rendererNativeBrowserShellTabsBridgeStore.getSnapshot()?.source.getSnapshot()
  return state ? openFilePickerWorkspaces(state, rendererChatShellService.getSnapshot().projectsById,
    rendererChatConversationService.getBrowserTabExtras) : []
}

export function readPaletteBindings() {
  return settingsPreferencesStore.getSnapshot().preferences.actionKeybindings as BrowserKeybindingsSnapshot | undefined
}

export function readRendererActionCatalog(promptId: string, includeHidden = false) {
  const state = rendererNativeBrowserShellTabsBridgeStore.getSnapshot()?.source.getSnapshot()
  const bindings = readPaletteBindings()
  const picker = filePickerAction(promptId, readOpenFilePickerWorkspaces())
  if (!bindings) return [picker, tabSearchAction(promptId)]
  const configuration = readActionsConfiguration()
  const resolved = includeHidden ? { ...configuration, overrides: Object.fromEntries(
    Object.entries(configuration.overrides ?? {}).map(([id, override]) => [id, { ...override, visible: true }]),
  ) } : configuration
  const available = new Set(bindings.commands.filter(command => rendererBrowserShortcutRegistry.get(command.id)).map(command => command.id))
  return [picker, ...buildActionCatalog(promptId, resolved, bindings, rendererActionContext(
    state, rendererProfilesStore.getSnapshot(), available, hasRecentlyClosed,
    Number(settingsPreferencesStore.getSnapshot().preferences.spaceCount ?? 0),
  ), recent)]
}

/** Keep an open palette current without replacing its search results, query or
 * selection. Batch source notifications and only publish changed action rows. */
export function subscribeRendererActionCatalog(
  promptId: string, onChange: (actions: OmnibarOverlaySuggestion[]) => void,
): () => void {
  let disposed = false
  let queued = false
  let restoreGeneration = 0
  let lastRows = JSON.stringify(readRendererActionCatalog(promptId))
  const changed = () => {
    if (disposed || queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      if (disposed) return
      const rows = readRendererActionCatalog(promptId)
      const serialized = JSON.stringify(rows)
      if (serialized === lastRows) return
      lastRows = serialized
      onChange(rows)
    })
  }
  const refreshRecentlyClosed = () => {
    const generation = ++restoreGeneration
    // Do not carry a previous prompt's restoration availability into a new one.
    hasRecentlyClosed = false
    changed()
    void rendererTabContentRuntimeService.hasRecentlyClosedEntry().then(available => {
      if (disposed || generation !== restoreGeneration) return
      hasRecentlyClosed = available
      changed()
    }).catch(() => { /* An unavailable history source leaves Reopen hidden. */ })
  }
  let unsubscribeTabs: (() => void) | undefined
  const bindTabs = () => {
    unsubscribeTabs?.()
    const source = rendererNativeBrowserShellTabsBridgeStore.getSnapshot()?.source
    let tabIds = source?.getSnapshot().tabs.map(tab => tab.tabId).join(',')
    unsubscribeTabs = source?.subscribe(() => {
      const nextTabIds = source.getSnapshot().tabs.map(tab => tab.tabId).join(',')
      if (nextTabIds !== tabIds) {
        tabIds = nextTabIds
        refreshRecentlyClosed()
      }
      changed()
    })
    refreshRecentlyClosed()
    changed()
  }
  const releases = [
    settingsPreferencesStore.subscribe(changed),
    rendererChatShellService.subscribe(changed),
    browserShellTabExtrasStore.subscribe(changed),
    rendererProfilesStore.subscribe(() => { refreshRecentlyClosed(); changed() }),
    rendererBrowserShortcutRegistry.subscribe(changed),
    rendererNativeBrowserShellTabsBridgeStore.subscribe(bindTabs),
  ]
  bindTabs()
  return () => {
    disposed = true
    unsubscribeTabs?.()
    for (const release of releases) release()
  }
}

export async function performRendererAction(id: BrowserShortcutId, targetTabId: number | null): Promise<void> {
  if (isMainOwnedWindow()) {
    await getMainWindowClient().execute({ type: 'capability', capability: 'omnibox', command: 'perform-action',
      argument: { actionId: id, tabId: targetTabId } })
    return
  }
  if (id === 'tabs.reopen-closed') {
    hasRecentlyClosed = await rendererTabContentRuntimeService.hasRecentlyClosedEntry()
  }
  const state = rendererNativeBrowserShellTabsBridgeStore.getSnapshot()?.source.getSnapshot()
  if (!state || state.activeTabId !== targetTabId || (targetTabId !== null && !state.tabs.some(tab => tab.tabId === targetTabId))) {
    throw new Error('The tab that opened Actions is no longer active. Reopen the menu.')
  }
  const command = readRendererActionCatalog('execute', true).find(row => row.actionId === id)
  if (!command || command.actionDisabledReason) throw new Error(command?.actionDisabledReason ?? 'This action is no longer available.')
  const custom = readActionsConfiguration().custom?.find(action => action.id === id)
  if (custom) {
    if (custom.args.target === 'current-tab') {
      if (targetTabId === null) throw new Error('Select a tab first.')
      rendererTabContentRuntimeService.navigateFromOmnibox(targetTabId, custom.args.url)
    } else if (await state.addTab(custom.args.url) === null) throw new Error('Could not open the new tab.')
  } else if (['chat.new', 'terminal.new', 'help.contact'].includes(id)) {
    const action = id === 'chat.new' ? 'new-chat' : id === 'terminal.new' ? 'new-terminal' : 'contact-team'
    await performOmnibarDefaultAction(action, omnibarDefaultActionContext(state, targetTabId), false, state)
  } else if (id === 'tabs.split-left') {
    if (targetTabId === null || await state.splitTabWithUrl(NEWTAB_URL, 'left', { anchorTabId: targetTabId }) === null) throw new Error('Could not add the split.')
  } else {
    const success = await window.browserShell.runBrowserShortcut(id, { source: 'menu', targetTabId })
    if (!success) throw new Error('The action could not run in this window.')
  }
  const index = recent.indexOf(id)
  if (index >= 0) recent.splice(index, 1)
  recent.unshift(id); recent.splice(20)
}

/** Registers commands once per host window, independently of React mounts. */
export function startRendererActions(
  openActions: (initialSubaction?: OmnibarOverlayShowRequest['initialSubaction']) => Promise<boolean>,
): () => void {
  const owner = {}
  const releases: Array<() => void> = []
  const reconcile = () => {
    for (const release of releases.splice(0)) release()
    const ids: BrowserShortcutId[] = ['chat.new', 'terminal.new', 'help.contact', 'tabs.split-left',
      ...(readActionsConfiguration().custom ?? []).map(action => action.id)]
    for (const id of ids) releases.push(rendererBrowserShortcutRegistry.register(id, owner, () => {
      const target = rendererNativeBrowserShellTabsBridgeStore.getSnapshot()?.source.getSnapshot().activeTabId ?? null
      void performRendererAction(id, target).catch(error => console.error('[actions]', error))
    }))
  }
  const releaseActions = rendererBrowserShortcutRegistry.register('actions.open', owner, () => {
    void openActions().catch(error => console.error('[actions]', error))
  })
  // Like Files, Search Tabs is a child of the window's Actions picker. Register
  // it here so keyboard/menu dispatch never depends on a mounted sidebar.
  const releaseTabSearch = rendererBrowserShortcutRegistry.register('tabs.search', owner, () => {
    void openActions(TAB_SEARCH_SUBACTION).catch(error => console.error('[actions]', error))
  })
  const unsubscribe = settingsPreferencesStore.subscribe(reconcile)
  reconcile()
  return () => {
    unsubscribe()
    releaseActions()
    releaseTabSearch()
    for (const release of releases.splice(0)) release()
  }
}
