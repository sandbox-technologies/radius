import { paletteChatActions } from '@shared/actions/catalog'
import { MainOmniboxService, type MainOmniboxHost, type MainOmniboxTarget } from '../features/navigation/main-omnibox-service'
import type { BrowserWindowCommand, BrowserWindowModel } from '@inspector/browser-runtime'
import { omnibarDefaultActionContext, performOmnibarDefaultAction,
  type OmnibarTabCommands } from '@shared/navigation/omnibox/default-actions'
import type { OmniboxContentSource } from '@shared/navigation/omnibox/chromium-session-service'
import { resolveProfileSearchProvider } from '@shared/navigation/intent'
import { resolveInternalPageAlias } from '@shared/internal-pages/urls'
import type { BrowserShellProfileRecord } from '@shared/profiles/contracts'
import { browserShellTabExtrasFromMetadata } from '@shared/tabs/tab-extras'
import { nativeProductGroups } from './tab-creation-policy'
import { createWindowActions, type WindowActionsEnvironment } from './window-actions'
import { captureWindowSplitPlaceholder } from './window-split-placeholder'

export interface WindowOmniboxPort extends Pick<MainOmniboxHost, 'show' | 'update' | 'hide' | 'favicons' | 'report' | 'siteIconDirectory'> {
  read(): BrowserWindowModel
  /** Command-time authority; the subscription projection can lag a queued
   * native observer delivery. Never use its revision as a new command fence. */
  readForCommand(): BrowserWindowModel
  siteSearch?(): MainOmniboxTarget['siteSearch']
  hasPaneHeaders: boolean
  profile(): BrowserShellProfileRecord
  authorize(): () => boolean
  observe(invalidated: () => void): () => void
  execute(command: BrowserWindowCommand): Promise<unknown>
  source(tabId: number | null): OmniboxContentSource
  focus(tabId: number): void
  find(tabId: number, query: string): void
  actions: WindowActionsEnvironment
}

/** Radius policy for a window-owned prompt. Reads only authoritative native
 * observations; neither React mounts nor renderer focus state own this lease. */
export function createWindowOmnibox(port: WindowOmniboxPort): MainOmniboxService {
  const recent: string[] = []
  return new MainOmniboxService({ ...port, resolve(command, argument, promptId, serviceAlive) {
    const request = argument as { tabId?: unknown; headerSearch?: unknown; requireActive?: unknown; splitAnchorTabId?: unknown } | undefined
    if (argument !== undefined && (!request || typeof request !== 'object' || Array.isArray(request)
      || Object.keys(request).some(key => !['tabId', 'requireActive', ...(command === 'focus-address' ? ['headerSearch'] : []), ...(command === 'focus-split' ? ['splitAnchorTabId'] : [])].includes(key))
      || request.headerSearch !== undefined && request.headerSearch !== true
      || request.requireActive !== undefined && (request.requireActive !== true || command !== 'focus-address')
      || (request.tabId !== undefined && (!Number.isSafeInteger(request.tabId) || Number(request.tabId) <= 0)))) {
      throw Error('Invalid window omnibox target')
    }
    const model = port.read(), profile = port.profile(), authorized = port.authorize()
    const tabId = request?.tabId === undefined ? model.activeTabId : request.tabId as number
    const tab = model.states.find(value => value.id === tabId)
    const webShortcut = command === 'change-tab'
    const headerSearch = request?.headerSearch === true ||
      (webShortcut && port.hasPaneHeaders && /^https?:\/\//i.test(tab?.url ?? ''))
    if (headerSearch && (tabId !== model.activeTabId || !/^https?:\/\//i.test(tab?.url ?? ''))) {
      throw Error('The web pane is no longer active')
    }
    if (tabId !== null && !tab) throw Error('The omnibox target is not owned by this window')
    if (request?.requireActive && tabId !== model.activeTabId) throw Error('The original tab activation was superseded')
    if (command === 'focus-address' && tabId === null) throw Error('There is no address to edit')
    if (command === 'focus-split' && (tabId === null || tabId !== model.activeTabId
      || !Number.isSafeInteger(request?.splitAnchorTabId) || Number(request?.splitAnchorTabId) <= 0)) {
      throw Error('Invalid split picker target')
    }
    const effectAuthorized = () => {
      if (!serviceAlive() || !authorized()) return false
      const nextProfile = port.profile()
      return nextProfile.id === profile.id && nextProfile.partition === profile.partition
    }
    const cancelSplit = command === 'focus-split' && tabId !== null ? captureWindowSplitPlaceholder({
      read: port.readForCommand, authorized: effectAuthorized, execute: port.execute, focus: port.focus,
    }, tabId, Number(request?.splitAnchorTabId)) : undefined
    const matchesTarget = (next: BrowserWindowModel) => {
      return effectAuthorized() && next.activeTabId === model.activeTabId && next.layout.focusedCellId === model.layout.focusedCellId
        && (tabId === null || next.ids.includes(tabId))
    }
    const isCurrent = () => matchesTarget(port.read())
    const requireCurrent = () => {
      const native = port.readForCommand()
      if (!matchesTarget(native)) throw Error('The original omnibox target is no longer available')
      return native
    }
    const requireTab = () => { if (tabId === null) throw Error('There is no address to edit'); return tabId }
    const open = async (url?: string, active = true) => {
      const native = requireCurrent()
      // All product entry points share defaults, surface identity, prewarming
      // and focus policy. The generic driver only implements browser mechanics.
      const result = await port.execute({ type: 'capability', capability: 'tab-creation', command: 'open',
        argument: { ...(url ? { url: resolveInternalPageAlias(url) } : {}), active,
          expectedRevision: native.revision } }) as { tabId?: number }
      if (typeof result?.tabId !== 'number' || !Number.isSafeInteger(result.tabId) || result.tabId <= 0) throw Error('Native tab creation returned no identity')
      return result.tabId
    }
    const tabs = (): OmnibarTabCommands => {
      const current = port.read()
      return {
        tabs: current.states.map(tab => ({ tabId: tab.id, url: tab.url ?? '', metadata: tab.metadata })),
        tabGroups: nativeProductGroups(current),
        addTab: (url, active) => open(url, active),
        addTabToGroupRight: async (groupId, url, options) => {
          const snapshot = requireCurrent()
          const result = await port.execute({ type: 'capability', capability: 'group-creation', command: 'open',
            argument: { groupId, url, expectedRevision: snapshot.revision,
              ...(options?.tabExtras ? { tabExtras: options.tabExtras } : {}) } }) as { tabId?: number }
          if (!Number.isSafeInteger(result?.tabId) || Number(result?.tabId) <= 0) throw Error('Native grouped creation returned no identity')
          return result.tabId as number
        },
        splitTabWithUrl: async (url, direction = 'right', options) => {
          const snapshot = requireCurrent()
          const anchor = options?.anchorTabId ?? tabId
          if (anchor === null) throw Error('The split anchor is no longer available')
          const result = await port.execute({ type: 'capability', capability: 'splits', command: 'open-url',
            argument: { tabId: anchor, url, direction, expectedRevision: snapshot.revision,
              expectedLayoutRevision: snapshot.layoutRevision,
              ...(options?.tabExtras ? { tabExtras: options.tabExtras } : {}) } }) as { tabId?: number }
          if (typeof result?.tabId !== 'number' || !Number.isSafeInteger(result.tabId) || result.tabId <= 0) throw Error('Native split creation returned no identity')
          return result.tabId
        },
      }
    }
    const destinationPicker = command === 'focus-split' || command === 'focus-address' || command === 'new-tab'
    const opensNewTab = command === 'new-tab' || tabId === null
    const context = { ...omnibarDefaultActionContext(tabs(), tabId), opensNewTab,
      replaceCurrentTab: !headerSearch && !opensNewTab && tabId !== null,
      replaceBlankTab: (command === 'focus-address' || command === 'focus-split') && tab?.url === 'about:blank' }
    const performDefaultAction = async (action: Parameters<typeof performOmnibarDefaultAction>[0], held: boolean) => {
      requireCurrent()
      await performOmnibarDefaultAction(action, context, held, tabs(), undefined, async (id, url) => {
        requireCurrent()
        await port.execute({ type: 'navigate', tabId: id, url: resolveInternalPageAlias(url) })
        if (effectAuthorized()) port.focus(id)
      }, {
        readTabExtras: id => browserShellTabExtrasFromMetadata(port.read().states.find(tab => tab.id === id)?.metadata),
        // Native creation seeds project metadata in the same operation.
        attachProject: () => {},
        startChatInCurrentTab: async () => { throw Error('This palette does not replace an existing project conversation') },
      })
    }
    let navigatedInPlace = false
    const source = port.source(tabId)
    const actions = createWindowActions(promptId, port.actions, { ...port,
      loadPageFavicon: url => port.favicons.ensureSavedPageFavicon(url, source),
      current: isCurrent, requireCurrent, effectAuthorized, tabs, performDefault: action => performDefaultAction(action, false),
    }, recent, !headerSearch)
    return {
      headerSearch,
      siteSearch: port.siteSearch?.(),
      isCurrent, observeInvalidation: port.observe,
      observeActions: actions.observe,
      actionsTabEnabled: !headerSearch && !cancelSplit && port.actions.settings().configuration.tab_to_activate !== false,
      initialSubaction: actions.initialSubaction(command),
      // AppKit's single-pane toolbar has no cell identity; split toolbars do.
      targetCellId: model.layout.slots.find(slot => slot.id === model.layout.activeSlotId)?.root.kind === 'split'
        ? model.layout.focusedCellId : null,
      sourceNativeLayoutRevision: model.layoutRevision,
      afterResponse: (response, navigated) => {
        // Chromium opens selected matches directly, bypassing ports.navigate.
        // Complete both paths once, while this prompt still owns the target.
        const restore = response.action === 'dismiss'
          ? !cancelSplit && response.restorePageFocus !== false
          : command !== 'new-tab' && (navigated || navigatedInPlace)
        if (!restore || tabId === null) return
        const current = port.readForCommand()
        if (current.activeTabId === tabId && matchesTarget(current)) port.focus(tabId)
      },
      onFinished: cancelSplit ? accepted => accepted ? undefined : cancelSplit() : undefined,
      ports: {
        useNativeSearchDescriptions: true,
        activeTabId: tabId, currentUrl: tab?.url ?? '', opensNewTab,
        webContents: source, searchProvider: resolveProfileSearchProvider(profile),
        readTabs: () => port.read().states.map(tab => ({ tabId: tab.id, browserTabId: tab.browserTabId ?? tab.id,
          url: tab.url ?? '', title: tab.title, favicons: tab.favicons ?? [] })),
        defaultActions: [],
        initialActionsMode: !headerSearch && !webShortcut,
        readActions: headerSearch ? undefined : () => paletteChatActions(actions.read(), destinationPicker), performAction: actions.perform, subactions: actions.subactions,
        navigate: async url => {
          if (opensNewTab) await open(url)
          else {
            await port.execute({ type: 'navigate', tabId: requireTab(), url: resolveInternalPageAlias(url) })
            navigatedInPlace = true
          }
        },
        reload: () => { void port.execute({ type: 'reload', tabId: requireTab() }).catch(port.report) },
        switchToTab: async id => { await port.execute({ type: 'activate', tabId: id }) },
        captureSearch: () => {},
        focusChat: () => { if (tabId !== null) port.focus(tabId) },
        openPageSearch: query => { if (tabId !== null) port.find(tabId, query) },
        performDefaultAction,
      },
    }
  } })
}
