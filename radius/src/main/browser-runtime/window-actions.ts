import { withKeybindingEditor } from '@shared/navigation/omnibox/keybinding-subaction'
import { basicTabCommand } from './basic-tab-menu'
import { windowCommandPalette, type PaletteSpaces } from './window-command-palette'
import { activeSlotPanes } from '@shared/tabs/adjacent-split-pane'
import type { BrowserWindowCommand, BrowserWindowModel } from '@inspector/browser-runtime'
import { buildActionCatalog } from '@shared/actions/catalog'
import { TAB_SEARCH_SUBACTION, type ActionsConfiguration } from '@shared/actions/contracts'
import type { BrowserKeybindingsSnapshot, BrowserShortcutId } from '@shared/shortcuts/contracts'
import type { BrowserShellProfileRecord } from '@shared/profiles/contracts'
import type { NativeBrowserShellTab } from '@shared/native-shell/contracts'
import type { TabSearchRecentlyClosedEntry } from '@shared/tab-search/contracts'
import type { BrowserShellListWorkspaceFilesRequest, BrowserShellListWorkspaceFilesResponse } from '@shared/files/contracts'
import { createFilePickerSubactions, filePickerAction, openFilePickerWorkspaces } from '@shared/navigation/omnibox/file-picker'
import { combineOmniboxSubactions, createTabSearchSubactions } from '@shared/navigation/omnibox/tab-search'
import type { OmnibarTabCommands } from '@shared/navigation/omnibox/default-actions'
import type { OmnibarDefaultAction, OmnibarOverlaySuggestion } from '@shared/omnibar-overlay/contracts'
import { browserShellTabExtrasFromMetadata } from '@shared/tabs/tab-extras'
import { getBrowserTabChromeTitle } from '@shared/tabs/browser-tab-title'
import { CHROME_BOOKMARKS_URL, CHROME_HISTORY_URL, FOCUSED_NEWTAB_URL, NEWTAB_URL, isNewtabUrl } from '@shared/internal-pages/urls'
import { isChatComposerSurfaceUrl } from '@shared/tabs/chat-composer-surface'
import { newChatTabCommand, nativeGroupProject, nativeProductGroups } from './tab-creation-policy'
import { resolvePinnedTabCloseShortcutTarget } from '@shared/tabs/pinned-tab-close-shortcut'
import { MAIN_WINDOW_ACTION_IDS, windowSelectionForShortcut } from '@shared/actions/window-command-ids'

export interface WindowActionsEnvironment {
  settings(): { configuration: ActionsConfiguration; bindings: BrowserKeybindingsSnapshot }
  observe(changed: () => void): () => void
  listFiles(request: BrowserShellListWorkspaceFilesRequest): Promise<BrowserShellListWorkspaceFilesResponse>
  presentedTabs(): ReadonlyArray<Pick<NativeBrowserShellTab, 'tabId' | 'url' | 'favicons'>>
  recentlyClosed(): Promise<TabSearchRecentlyClosedEntry[]>
  /** Only handlers that are actually owned by main in this window. */
  mainCommands: readonly BrowserShortcutId[]
  runMainCommand(id: BrowserShortcutId, tabId: number | null): void
  profileCount(): number
  changeKeybinding?(id: BrowserShortcutId, accelerator: string): unknown
  copyPageLink?(url: string): Promise<void> | void
  newWindow?(): void
  spaces?: PaletteSpaces
  spaceCount(): number
}

export function createWindowActions(promptId: string, environment: WindowActionsEnvironment, port: {
  read(): BrowserWindowModel
  loadPageFavicon(url: string): Promise<string | null>
  profile(): BrowserShellProfileRecord
  observe(changed: () => void): () => void
  requireCurrent?(): BrowserWindowModel
  current(): boolean
  effectAuthorized(): boolean
  execute(command: BrowserWindowCommand): Promise<unknown>
  tabs(): OmnibarTabCommands
  focus(id: number): void
  performDefault(action: OmnibarDefaultAction): Promise<void>
  report(error: unknown): void
}, recent: string[], commandPalette = false) {
  const profile = port.profile(), tabId = port.read().activeTabId
  let closed: TabSearchRecentlyClosedEntry[] = [], disposed = false
  let historyGeneration = 0
  let notify = () => {}
  const requireCurrent = () => { if (!port.current()) throw Error('The Actions target is no longer available') }
  const requireAuthorized = () => { if (!port.effectAuthorized()) throw Error('The Actions authorization was revoked') }
  const profileKey = () => `${port.profile().id}:${port.profile().partition}`
  const workspaces = () => {
    const model = port.read(), groups = nativeProductGroups(model)
    const projects = Object.fromEntries(groups.flatMap(group => {
      const project = nativeGroupProject(model, group)
      return group.projectId && project ? [[group.projectId, {
        rootPath: project.projectPath, label: project.projectLabel ?? group.name, kind: project.workspaceKind,
        workspaceId: project.workspaceId, sourceProjectPath: project.sourceProjectPath,
      }]] : []
    }))
    const metadata = new Map(model.states.map(tab => [tab.id, tab.metadata]))
    return openFilePickerWorkspaces({ tabs: model.ids.map(tabId => ({ tabId })), tabGroups: groups, tabGroupSections: [] },
      projects, id => browserShellTabExtrasFromMetadata(metadata.get(id)))
  }
  const loadRecent = async () => {
    const generation = ++historyGeneration
    const result = profile.offTheRecord ? [] : await environment.recentlyClosed()
    if (!disposed && generation === historyGeneration && port.current()) { closed = result; notify() }
    return result
  }
  const files = createFilePickerSubactions(promptId, {
    readWorkspaces: workspaces, profileKey,
    listFiles: request => { requireCurrent(); return environment.listFiles(request) },
    readTabs: () => ({ ...port.tabs(),
      setActiveTab: async id => { requireAuthorized(); await port.execute({ type: 'activate', tabId: id }); requireAuthorized(); port.focus(id) },
      loadAddress: (url, { tabId }) => { requireCurrent(); return port.execute({ type: 'navigate', tabId, url }) },
    }),
  })
  const tabs = createTabSearchSubactions(promptId, {
    profileKey, loadRecentlyClosed: loadRecent, loadPageFavicon: port.loadPageFavicon,
    footerActions: { history: !profile.offTheRecord && profile.allowChromeHistory !== false, bookmarks: profile.allowChromeWebUI !== false },
    readEntries: () => {
      const model = port.read(), byId = new Map(model.states.map(tab => [tab.id, tab]))
      const presented = new Map(environment.presentedTabs().map(tab => [tab.tabId, tab]))
      return model.ids.flatMap(id => {
        const tab = byId.get(id)
        const artwork = presented.get(id)
        return tab ? [{ tabId: id, title: getBrowserTabChromeTitle(tab), url: tab.url ?? '', active: id === model.activeTabId,
          faviconDataUri: (artwork && artwork.url === tab.url ? artwork.favicons[0] : undefined)
            ?? tab.favicons?.find(value => value.startsWith('data:image/')) }] : []
      })
    },
    perform: async response => {
      requireCurrent()
      if (response.action === 'select' && response.tabId !== null) {
        await port.execute({ type: 'activate', tabId: response.tabId }); requireAuthorized(); port.focus(response.tabId)
      } else if (response.action === 'restore-recently-closed') {
        await port.execute({ type: 'capability', capability: 'recently-closed', command: 'restore',
          argument: { id: response.recentlyClosedEntryId, type: response.recentlyClosedEntryType } })
      } else if (response.action === 'open-history' || response.action === 'open-bookmarks') {
        if (response.action === 'open-history' && (profile.offTheRecord || profile.allowChromeHistory === false)) throw Error('History is unavailable in this profile')
        await port.tabs().addTab(response.action === 'open-history' ? CHROME_HISTORY_URL : CHROME_BOOKMARKS_URL)
      }
    },
  })
  const read = (includeHidden = false): OmnibarOverlaySuggestion[] => {
    const { configuration, bindings } = environment.settings(), model = port.read()
    const tab = model.states.find(tab => tab.id === tabId), groups = nativeProductGroups(model)
    const group = groups.find(group => group.tabIds.includes(tabId ?? -1))
    const available = new Set([...MAIN_WINDOW_ACTION_IDS, ...environment.mainCommands, ...(configuration.custom ?? []).map(action => action.id)])
    const resolved = includeHidden ? { ...configuration, overrides: Object.fromEntries(Object.entries(configuration.overrides ?? {})
      .map(([id, value]) => [id, { ...value, visible: true }])) } : configuration
    return [filePickerAction(promptId, workspaces()), ...buildActionCatalog(promptId, resolved,
      { ...bindings, commands: bindings.commands.filter(command => available.has(command.id)) }, {
        hasTab: Boolean(tab), hasGroup: Boolean(group), hasProject: group?.kind === 'project-chat' && Boolean(group.projectId),
        isWeb: /^https?:\/\//i.test(tab?.url ?? ''), isChat: isChatComposerSurfaceUrl(tab?.url ?? ''), isNewChat: isNewtabUrl(tab?.url ?? ''),
        profileCount: environment.profileCount(), spaceCount: environment.spaceCount(),
        splitNavigation: { panes: activeSlotPanes(model.layout), activeTabId: model.activeTabId },
        tabCount: model.ids.length, tabSlotCount: model.layout.slots.length, activeTabIndex: model.ids.indexOf(tabId ?? -1),
        canGoBack: tab?.canGoBack === true, canGoForward: tab?.canGoForward === true, isLoading: tab?.loading === true,
        canBookmark: false, canOpenHistory: !profile.offTheRecord && profile.allowChromeHistory !== false,
        isPrivate: profile.offTheRecord === true, hasRecentlyClosed: closed.length > 0, availableRendererCommands: available,
      }, recent)]
  }
  const children = combineOmniboxSubactions(files, tabs)
  const palette = commandPalette && windowCommandPalette(promptId, {
    execute: port.execute, copyPageLink: environment.copyPageLink,
    live: port.requireCurrent ?? port.read,
    canExplainRestore: () => !profile.offTheRecord && !closed.length &&
      environment.settings().configuration.overrides?.['tabs.reopen-closed']?.visible !== false,
    model: port.read, current: port.current, spaces: profile.offTheRecord ? undefined : environment.spaces,
    newWindow: profile.offTheRecord ? undefined : environment.newWindow,
    tabCommand: (id, command) => port.execute(basicTabCommand(id, command)!),
    activate: id => port.execute({ type: 'activate', tabId: id }),
    renameTab: (id, name) => port.execute({ type: 'capability', capability: 'tab-metadata', command: 'set-title',
      argument: { tabId: id, title: name } }),
  }, children)
  return {
    read: () => palette ? palette.read(read()) : read(),
    initialSubaction: (command: string) => command === 'search-tabs' ? TAB_SEARCH_SUBACTION
      : command === 'files' ? filePickerAction(promptId, workspaces()).subaction : undefined,
    subactions: palette && environment.changeKeybinding
      ? withKeybindingEditor(palette.subactions, () => read(), () => environment.settings().bindings,
        (id, accelerator) => { requireCurrent(); palette.validate(id); return environment.changeKeybinding!(id, accelerator) })
      : palette ? palette.subactions : children,
    observe(changed: () => void) {
      notify = changed
      const releases = [environment.observe(changed), port.observe(changed)]
      void loadRecent().catch(port.report)
      return () => { disposed = true; notify = () => {}; for (const release of releases) release() }
    },
    async perform(id: BrowserShortcutId) {
      requireCurrent()
      if (palette && id.startsWith('palette.')) return palette.perform(id)
      if (palette) palette.validate(id)
      if (id === 'tabs.reopen-closed') await loadRecent()
      requireCurrent()
      if (!read(true).some(row => row.actionId === id)) throw Error('This action is no longer available')
      const custom = environment.settings().configuration.custom?.find(action => action.id === id)
      const selection = windowSelectionForShortcut(id)
      const requireTab = () => { if (tabId === null) throw Error('Select a tab first'); return tabId }
      if (selection) {
        await port.execute({ type: 'select', target: selection })
      } else if (custom) {
        if (custom.args.target === 'current-tab') await port.execute({ type: 'navigate', tabId: requireTab(), url: custom.args.url })
        else await port.tabs().addTab(custom.args.url)
      } else if (id === 'chat.new' || id === 'terminal.new' || id === 'help.contact' || id === 'tabs.new-in-active-group') {
        await port.performDefault(id === 'chat.new' ? 'new-chat' : id === 'terminal.new' ? 'new-terminal'
          : id === 'tabs.new-in-active-group' ? 'new-chat-in-group' : 'contact-team')
      } else if (id === 'tabs.split-left' || id === 'tabs.split-right' || id === 'tabs.split-down') {
        const direction = id === 'tabs.split-left' ? 'left' : id === 'tabs.split-down' ? 'down' : 'right'
        await port.tabs().splitTabWithUrl(direction === 'left' ? NEWTAB_URL : FOCUSED_NEWTAB_URL, direction, { anchorTabId: requireTab() })
      } else if (id === 'tabs.new' || id === 'address-bar.focus') {
        await port.execute(id === 'tabs.new' ? newChatTabCommand(port.read())
          : { type: 'capability', capability: 'omnibox', command: 'change-tab' })
      } else if (id === 'tabs.reopen-closed') {
        await port.execute({ type: 'capability', capability: 'recently-closed', command: 'restore' })
      } else if (id === 'tabs.close') {
        const model = port.read(), pinned = new Set(model.states.filter(tab => tab.pinned).map(tab => tab.id)), id = requireTab()
        const target = resolvePinnedTabCloseShortcutTarget({ tabId: id, pinned: pinned.has(id) },
          model.ids.map(tabId => ({ tabId, pinned: pinned.has(tabId) })), model.layout)
        if (target !== null) await port.execute(target === undefined ? { type: 'close', tabId: id } : { type: 'activate', tabId: target })
      } else if (id === 'tabs.reload' || id === 'nav.back' || id === 'nav.forward' || id === 'nav.stop') {
        await port.execute({ type: id === 'tabs.reload' ? 'reload' : id === 'nav.back' ? 'back' : id === 'nav.forward' ? 'forward' : 'stop', tabId: requireTab() })
      } else if (environment.mainCommands.includes(id)) environment.runMainCommand(id, tabId)
      else throw Error('This action has no main-process handler')
      const index = recent.indexOf(id)
      if (index >= 0) recent.splice(index, 1)
      recent.unshift(id); recent.splice(20)
    },
  }
}
