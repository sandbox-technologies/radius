import assert from 'node:assert/strict'
import { filePickerAction } from '../../src/renderer/features/navigation/services/renderer-omnibox-subactions'
import { tabSearchAction } from '../../src/renderer/features/navigation/services/renderer-omnibox-tab-search'
import { TAB_SEARCH_SUBACTION } from '../../src/shared/actions/contracts'
import { getShortcut } from '../../src/shared/shortcuts/contracts'
import { startRendererActions } from '../../src/renderer/features/navigation/services/renderer-actions-service'
import { rendererBrowserShortcutRegistry } from '../../src/renderer/lib/shortcuts/renderer-browser-shortcut-registry'
import test from 'node:test'

import { RendererOmniboxActivationService } from '../../src/renderer/features/navigation/services/renderer-omnibox-activation-service.ts'
import type { OmniboxCapableWebContents } from '../../src/renderer/features/navigation/services/renderer-omnibox-chromium-session-service.ts'
import {
  RendererOmniboxFocusedSessionService,
  type RendererOmniboxFocusedSessionBinding,
  type RendererOmniboxFocusedSessionHost,
} from '../../src/renderer/features/navigation/services/renderer-omnibox-focused-session-service.ts'
import { RendererOmniboxInteractionService } from '../../src/renderer/features/navigation/services/renderer-omnibox-interaction-service.ts'
import type {
  RendererOmniboxSessionBeginOptions,
  RendererOmniboxSessionController,
} from '../../src/renderer/features/navigation/services/renderer-omnibox-session-controller.ts'
import {
  RendererOmniboxSessionLifecycleService,
  type RendererOmniboxSessionContentView,
} from '../../src/renderer/features/navigation/services/renderer-omnibox-session-lifecycle.ts'
import {
  RendererOmniboxWindowController,
  type RendererOmniboxSurfaceBinding,
  type RendererOmniboxWindowControllerHost,
} from '../../src/renderer/features/navigation/services/renderer-omnibox-window-controller.ts'
import type {
  RendererWindowSearchProviderBinding,
  RendererWindowSearchProviderOwner,
} from '../../src/renderer/features/navigation/services/renderer-window-search-provider-service.ts'
import { DEFAULT_SEARCH_PROVIDER, type SearchProvider } from '../../src/shared/navigation/intent.ts'
import type {
  OmnibarOverlayInputEvent,
  OmnibarOverlayShowRequest,
  OmnibarOverlayShowResponse,
} from '../../src/shared/omnibar-overlay/contracts.ts'
import { buildRadiusCoreExtensionSurfaceUrl } from '../../src/shared/radius-core-surfaces/index.ts'
import { getBrowserFocusIntent, requestBrowserFocus } from '../../src/renderer/features/navigation/lib/browser-focus-intent.ts'
import { settingsPreferencesStore } from '../../src/renderer/features/settings/state/settings-preferences-store.ts'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

function createHarness(options: {
  groupId?: string
  projectChat?: { projectPath: string; projectLabel?: string }
  overlayAvailable?: boolean | Promise<boolean>
  overlayResponse?: OmnibarOverlayShowResponse | Promise<OmnibarOverlayShowResponse>
  handleResponse?: (response: OmnibarOverlayShowResponse) => Promise<boolean>
  searchProviderForWebContentsId?: (webContentsId: number | null) => SearchProvider | null
  streamingAvailable?: boolean
} = {}) {
  const activation = new RendererOmniboxActivationService()
  const hiddenPrompts: string[] = []
  const lifecycle = new RendererOmniboxSessionLifecycleService({
    hideOverlay: async (promptId) => {
      hiddenPrompts.push(promptId)
      return true
    },
    reportError: () => undefined,
    schedule: (callback) => { callback() },
  })
  const focusedSessions = new RendererOmniboxFocusedSessionService(activation, lifecycle)
  const focusedUpdates: RendererOmniboxFocusedSessionBinding[] = []
  const focusedDisposals: string[] = []
  let focusedHostCreations = 0
  const focusedFactory = {
    createHost: () => {
      focusedHostCreations += 1
      const host = focusedSessions.createHost()
      return {
        sessionToken: host.sessionToken,
        update: (binding: RendererOmniboxFocusedSessionBinding) => {
          focusedUpdates.push(binding)
          host.update(binding)
        },
        activateCurrent: () => host.activateCurrent(),
        currentPromptId: () => host.currentPromptId(),
        isSessionOwner: () => host.isSessionOwner(),
        isCurrentPrompt: (promptId: string) => host.isCurrentPrompt(promptId),
        matchesSessionTarget: (tabId: number | null, webContentsId: number | null) => (
          host.matchesSessionTarget(tabId, webContentsId)
        ),
        releaseSession: (reason: string) => host.releaseSession(reason),
        setInputSubscription: (promptId: string, unsubscribe: () => void) => (
          host.setInputSubscription(promptId, unsubscribe)
        ),
        finish: (promptId: string, restorePageFocus?: boolean) => host.finish(promptId, restorePageFocus),
        dispose: (reason?: string) => {
          focusedDisposals.push(reason ?? 'host-disposed')
          host.dispose(reason)
        },
        invalidateForCancellation: () => host.invalidateForCancellation(),
      } as unknown as RendererOmniboxFocusedSessionHost
    },
  }

  const searchDescriptions: string[] = []
  const prefetches: Array<{ id: number | null; url: string }> = []
  const sessionBegins: RendererOmniboxSessionBeginOptions[] = []
  const sessionFinishes: string[] = []
  const startedPrompts: string[] = []
  const inputEvents: OmnibarOverlayInputEvent[] = []
  const responses: Array<{ promptId: string; response: OmnibarOverlayShowResponse }> = []
  let searchDescription = 'Google Search'
  const session = {
    get searchDescription() { return searchDescription },
    get scope() { return null },
    setSearchDescription: (value: string) => {
      searchDescription = value
      searchDescriptions.push(value)
    },
    isStreamingAvailable: () => options.streamingAvailable ?? true,
    prefetch: (target: OmniboxCapableWebContents | null | undefined, url: string) => {
      prefetches.push({ id: target?.id ?? null, url })
    },
    begin: (beginOptions: RendererOmniboxSessionBeginOptions) => {
      sessionBegins.push(beginOptions)
    },
    finish: (promptId: string) => {
      sessionFinishes.push(promptId)
      return true
    },
    retargetEmpty: () => true,
    startInitialWork: (promptId: string) => { startedPrompts.push(promptId) },
    handleInput: (event: OmnibarOverlayInputEvent) => { inputEvents.push(event) },
    handleResponse: async (promptId: string, response: OmnibarOverlayShowResponse) => {
      responses.push({ promptId, response })
      return options.handleResponse?.(response) ?? false
    },
  } as unknown as RendererOmniboxSessionController

  const searchProvidersByOwner = new Map<RendererWindowSearchProviderOwner, SearchProvider>()
  const searchProviderReleases: RendererWindowSearchProviderOwner[] = []
  const searchProviders = {
    getProvider: (owner: RendererWindowSearchProviderOwner) => (
      searchProvidersByOwner.get(owner) ?? null
    ),
    release: (owner: RendererWindowSearchProviderOwner) => {
      searchProviderReleases.push(owner)
      return searchProvidersByOwner.delete(owner)
    },
    update: (
      owner: RendererWindowSearchProviderOwner,
      binding: RendererWindowSearchProviderBinding,
    ) => {
      const webContentsId = (binding.webContents as { id?: number } | null)?.id ?? null
      const provider = options.searchProviderForWebContentsId?.(webContentsId)
        ?? binding.fallbackProvider
      searchProvidersByOwner.set(owner, provider)
      return provider
    },
  }

  const overlayRequests: OmnibarOverlayShowRequest[] = []
  const inputListeners = new Set<(event: OmnibarOverlayInputEvent) => void>()
  let inputUnsubscribes = 0
  let searchCaptures = 0
  const durationEvents: Array<{ name: string; data?: Record<string, unknown> }> = []
  const recordedEvents: Array<{ name: string; data?: Record<string, unknown> }> = []
  const surfaceCalls: string[] = []
  const defaultActionContexts: Parameters<RendererOmniboxWindowControllerHost['performDefaultAction']>[1][] = []
  const autocompleteSources: Array<OmniboxCapableWebContents> = []
  const destroyedAutocompleteSources: number[] = []
  const host: RendererOmniboxWindowControllerHost = {
    createAutocompleteSource: () => {
      const source = { id: 100 + autocompleteSources.length, isDestroyed: false,
        omnibox: { suggest: async () => ({ requestId: 'profile-request', suggestions: [] }) },
        destroy() { this.isDestroyed = true; destroyedAutocompleteSources.push(this.id) },
      } as unknown as OmniboxCapableWebContents
      autocompleteSources.push(source)
      return source
    },
    readDefaultActionContext: (anchorTabId) => ({ anchorTabId, groupId: options.groupId ?? null,
      ...(options.projectChat ? { projectChat: options.projectChat } : {}) }),
    performDefaultAction: async (action, context, commandHeld, createTabInGroup) => {
      defaultActionContexts.push(context)
      surfaceCalls.push(`default:${action}:${context.anchorTabId}:${commandHeld}`)
      if (action === 'new-chat-in-group' && context.groupId) await createTabInGroup?.(context.groupId)
    },
    captureSearch: () => { searchCaptures += 1 },
    focusChat: (tabId) => { surfaceCalls.push(`focus-chat:${tabId ?? 'none'}`) },
    focusAcceptedNavigation: () => { surfaceCalls.push('focus-accepted-navigation') },
    getFallbackSearchProvider: () => DEFAULT_SEARCH_PROVIDER,
    getContentViewElement: tabId => tabId === null ? null : contentView,
    isOverlayAvailable: () => options.overlayAvailable ?? true,
    notifyPageFocusChanged: (target, promptId, active) => {
      surfaceCalls.push(`focus-changed:${target?.id ?? 'none'}:${promptId}:${active}`)
    },
    now: () => 100,
    navigate: (tabId, target) => {
      surfaceCalls.push(`navigate:${tabId ?? 'none'}:${target}`)
    },
    openPageSearch: (query) => { surfaceCalls.push(`page-search:${query}`) },
    readTabs: () => [],
    recordDuration: (name, _startedAtMs, data) => { durationEvents.push({ name, data }) },
    recordEvent: (name, data) => { recordedEvents.push({ name, data }) },
    reload: (tabId) => { surfaceCalls.push(`reload:${tabId ?? 'none'}`) },
    showOverlay: async (request) => {
      overlayRequests.push(request)
      const inputEvent = {
        promptId: request.promptId,
        type: 'input' as const,
        value: 'radius browser',
      }
      for (const listener of inputListeners) listener(inputEvent)
      return options.overlayResponse ?? { action: 'submit', value: 'radius browser' }
    },
    share: () => { surfaceCalls.push('share') },
    subscribeInput: (listener) => {
      inputListeners.add(listener)
      return () => {
        inputListeners.delete(listener)
        inputUnsubscribes += 1
      }
    },
    switchToTab: (tabId) => { surfaceCalls.push(`switch:${tabId}`) },
  }
  const interaction = new RendererOmniboxInteractionService({
    now: host.now,
    recordDuration: host.recordDuration,
    recordEvent: host.recordEvent,
    reportError: () => undefined,
  })
  const controller = new RendererOmniboxWindowController(
    focusedFactory,
    session,
    interaction,
    searchProviders,
    host,
  )

  const contentViewCalls: string[] = []
  const contentView: RendererOmniboxSessionContentView = {
    blur: () => { contentViewCalls.push('blur') },
    focus: () => { contentViewCalls.push('focus') },
    focusGuest: () => {
      contentViewCalls.push('focus-guest')
      return true
    },
    getBoundWebContentsId: () => 42,
    isConnected: true,
  }
  const webContents = {
    id: 42,
    omnibox: {
      suggest: async () => ({ requestId: 'request', suggestions: [] }),
    },
  } as unknown as OmniboxCapableWebContents
  const binding = (
    overrides: Partial<RendererOmniboxSurfaceBinding> = {},
  ): RendererOmniboxSurfaceBinding => ({
    acceptsFocusRequests: true,
    activeTabId: 7,
    blurAddressInput: () => { surfaceCalls.push('blur-address') },
    currentUrl: 'https://example.test/path',
    displaySubtitle: null,
    displayTitle: null,
    enabled: true,
    focusFallback: () => {
      surfaceCalls.push('focus-fallback')
      return true
    },
    measureLegacyFallbackPresentation: () => {
      surfaceCalls.push('measure-launch')
      return {
        accentColor: '#123456',
        anchorRect: { x: 10, y: 20, width: 600, height: 456 },
      }
    },
    webContents,
    ...overrides,
  })

  return {
    autocompleteSources,
    destroyedAutocompleteSources,
    defaultActionContexts,
    activation,
    binding,
    contentViewCalls,
    controller,
    durationEvents,
    focusedDisposals,
    get focusedHostCreations() { return focusedHostCreations },
    focusedSessions,
    focusedUpdates,
    hiddenPrompts,
    get inputUnsubscribes() { return inputUnsubscribes },
    inputEvents,
    lifecycle,
    overlayRequests,
    prefetches,
    recordedEvents,
    responses,
    searchProviderReleases,
    get searchCaptures() { return searchCaptures },
    searchDescriptions,
    sessionBegins,
    sessionFinishes,
    startedPrompts,
    surfaceCalls,
    webContents,
  }
}

test('Cmd+Shift+A dispatch opens the child without a sidebar mount, and Cmd+L opens the empty picker', async () => {
  const h = createHarness()
  const owner = {}
  h.controller.update(owner, h.binding())
  let opening: Promise<boolean> | undefined
  const stop = startRendererActions(subaction => {
    opening = h.controller.activateActions(subaction)
    return opening
  })
  const releaseLegacy = rendererBrowserShortcutRegistry.register('tabs.search', {}, () => {
    assert.fail('A mounted sidebar must not override the window-owned subaction')
  }, 'declarative')
  try {
    assert.equal(getShortcut('tabs.search')?.accelerator, 'CommandOrControl+Shift+A')
    assert.equal(getShortcut('tabs.search')?.target, 'main', 'main owns keyboard/menu dispatch; this adapter remains for unmanaged windows')
    rendererBrowserShortcutRegistry.get('tabs.search')!()
    assert.ok(opening, 'the actual registered command reaches the window picker')
    await opening
    assert.equal(h.overlayRequests[0].initialActionsMode, true)
    assert.deepEqual(h.overlayRequests[0].initialSubaction, TAB_SEARCH_SUBACTION)
    assert.equal(h.overlayRequests[0].initialValue, '')
    assert.equal(h.overlayRequests[0].selectInitialText, false)
    assert.equal(h.surfaceCalls.some(call => call.startsWith('navigate:')), false)
    rendererBrowserShortcutRegistry.get('actions.open')!()
    await opening
    assert.equal(h.overlayRequests.at(-1)?.initialActionsMode, true)
    assert.equal(h.overlayRequests.at(-1)?.initialSubaction, undefined)
    await h.controller.activatePicker()
    const picker = h.sessionBegins.at(-1)!
    assert.equal(picker.opensNewTab, false)
    picker.navigate('https://destination.test')
    assert(h.surfaceCalls.some(call => call.includes('https://destination.test')))
    assert.equal(h.overlayRequests.at(-1)?.initialValue, '')
    assert.equal(h.overlayRequests.at(-1)?.initialActionsMode, false)
    assert.equal(h.overlayRequests.at(-1)?.initialSubaction, undefined)
    await h.controller.activateSurface(owner)
    assert.equal(h.overlayRequests.at(-1)?.initialActionsMode, false)
    assert.equal(h.overlayRequests.at(-1)?.initialSubaction, undefined)
    assert.equal(h.overlayRequests.at(-1)?.initialValue, 'https://example.test/path')
  } finally {
    stop()
    releaseLegacy()
  }
  assert.equal(rendererBrowserShortcutRegistry.get('tabs.search'), undefined)
})

test('accepted native navigation hands off focus even after its source session changes tabs', async () => {
  const completion = deferred<boolean>()
  const h = createHarness({ handleResponse: () => completion.promise })
  const owner = {}
  h.controller.update(owner, h.binding())
  const opening = h.controller.activateSurface(owner)
  for (let i = 0; i < 8 && !h.responses.length; i++) await Promise.resolve()
  assert.equal(h.responses.length, 1)
  assert.equal(getBrowserFocusIntent()?.target, 'address-bar')
  h.controller.update(owner, h.binding({ activeTabId: 19,
    webContents: { ...h.webContents, id: 19 } as OmniboxCapableWebContents }))
  assert.equal(h.lifecycle.isOpen(), false, 'native activation released the old prompt')
  completion.resolve(true)
  await opening
  assert.equal(h.surfaceCalls.filter(call => call === 'focus-accepted-navigation').length, 1)
})

test('navigation completion never steals a newer page, chrome, chat or address-bar intent', async () => {
  for (const target of ['page', 'browser-chrome', 'chat-composer', 'address-bar'] as const) {
    const completion = deferred<boolean>()
    const h = createHarness({ handleResponse: () => completion.promise })
    const owner = {}
    h.controller.update(owner, h.binding())
    const opening = h.controller.activateSurface(owner)
    for (let i = 0; i < 8 && !h.responses.length; i++) await Promise.resolve()
    assert.equal(h.responses.length, 1)
    const newer = requestBrowserFocus(19, target)
    completion.resolve(true)
    await opening
    assert.equal(h.surfaceCalls.includes('focus-accepted-navigation'), false, target)
    assert.equal(getBrowserFocusIntent(), newer)
  }
})

test('same-tab native submissions hand off focus, but rejected submissions and palette actions do not', async () => {
  for (const [accepted, radiusAction, expected] of [[true, false, true], [false, false, false], [true, true, false]] as const) {
    const h = createHarness({ handleResponse: async () => accepted,
      overlayResponse: { action: 'submit', value: 'https://example.test/',
        ...(radiusAction ? { selectedSuggestion: { id: 'action', index: 0, type: 'radius-action' } } : {}) } })
    const owner = {}
    h.controller.update(owner, h.binding())
    await h.controller.activateSurface(owner)
    assert.equal(h.surfaceCalls.includes('focus-accepted-navigation'), expected)
  }
})

test('address and New Tab menus preserve the project-aware group creation port', async () => {
  for (const newTab of [false, true]) {
    const harness = createHarness({ groupId: 'project-group' })
    const owner = {}
    const groups: string[] = []
    harness.controller.update(owner, harness.binding({
      createTabInGroup: async (group) => { groups.push(group); return 17 },
    }))
    if (newTab) await harness.controller.activateForNewTab(owner, () => {})
    else await harness.controller.activateSurface(owner)
    const session = harness.sessionBegins[0]
    assert.deepEqual(session.defaultActions?.map(row => row.title),
      ['New Chat', 'New Terminal', 'Contact the team'])
    assert.equal(session.initialValue, newTab ? '' : 'https://example.test/path')
    await session.performDefaultAction?.('new-chat-in-group', false)
    assert.deepEqual(groups, ['project-group'])
  }
})

test('Cmd+L and Cmd+T enable Tab for Actions and advertise it unless disabled in config', async (t) => {
  const snapshot = settingsPreferencesStore.getSnapshot()
  let tabToActivate: boolean | undefined
  t.mock.method(settingsPreferencesStore, 'getSnapshot', () => ({
    ...snapshot,
    preferences: { ...snapshot.preferences, actionsConfiguration: { tab_to_activate: tabToActivate } },
  }))
  for (tabToActivate of [undefined, true, false]) {
    for (const newTab of [false, true]) {
      const harness = createHarness()
      const owner = {}
      harness.controller.update(owner, harness.binding())
      if (newTab) await harness.controller.activateForNewTab(owner, () => {})
      else await harness.controller.activateSurface(owner)
      const request = harness.overlayRequests[0]
      assert.equal(request.actionsTabEnabled, tabToActivate !== false)
      assert.equal(request.placeholder, tabToActivate !== false
        ? 'Search or enter URL. Tab for actions' : 'Search or enter URL')
      assert.equal(request.initialValue, newTab ? '' : 'https://example.test/path')
      assert.equal(request.selectInitialText, !newTab)
    }
  }
})

test('new-tab search opens empty without navigating or creating until submission', async () => {
  const harness = createHarness()
  const owner = {}
  const destinations: string[] = []
  harness.controller.update(owner, harness.binding({ displayTitle: 'Existing page', displaySubtitle: 'Keep me' }))
  assert.equal(await harness.controller.activateForNewTab(owner, url => destinations.push(url)), true)
  assert.deepEqual(destinations, [])
  const begin = harness.sessionBegins.at(-1)!
  assert.equal(begin.initialValue, '')
  assert.equal(begin.currentUrl, 'https://example.test/path')
  assert.equal(begin.opensNewTab, true)
  assert.equal(begin.isShowingFriendlyUrlValue, false)
  assert.equal(harness.overlayRequests.at(-1)?.placeholder, 'Search or enter URL. Tab for actions')
  assert.equal(harness.overlayRequests.at(-1)?.initialValue, '')
  assert.equal(harness.overlayRequests.at(-1)?.selectInitialText, false)
  begin.navigate('https://new.example/')
  assert.deepEqual(destinations, ['https://new.example/'])
})

test('both project menus offer the same deduplicated group actions', async () => {
  for (const newTab of [false, true]) {
    const h = createHarness({ groupId: 'project-group', projectChat: { projectPath: '/repos/radius' } })
    const owner = {}
    h.controller.update(owner, h.binding({ currentUrl: 'radius://chat/?id=original' }))
    if (newTab) await h.controller.activateForNewTab(owner, () => {})
    else await h.controller.activateSurface(owner)
    const rows = h.sessionBegins[0].defaultActions!
    assert.deepEqual(rows.map(row => row.paletteAction),
      ['new-chat', 'new-terminal', 'contact-team'])
    assert.equal(h.sessionBegins[0].initialValue, '')
    assert.deepEqual(h.overlayRequests[0].defaultActions, rows)
  }
})

test('Command-T always opens empty while the address selector selects document URLs', async () => {
  for (const newTab of [false, true]) {
    for (const url of [
      'https://example.test/search?q=a%20b&next=%2F#details',
      'http://localhost:3000/chat',
      'file:///tmp/document.html',
      'blob:https://example.test/document',
      'radius://chat/?id=conversation',
      'radius://terminal/?scopeId=s&conversationId=c&terminalInstanceId=t',
      'radius://diffs/', 'radius://files/', 'about:blank', 'chrome://newtab/',
      buildRadiusCoreExtensionSurfaceUrl('chat')!,
      buildRadiusCoreExtensionSurfaceUrl('terminal')!,
      buildRadiusCoreExtensionSurfaceUrl('diffs')!,
    ]) {
      const harness = createHarness({ overlayResponse: { action: 'dismiss' } })
      const owner = {}
      harness.controller.update(owner, harness.binding({
        currentUrl: url,
        displayTitle: 'Page title must not become the editable URL',
        displaySubtitle: 'Project',
      }))
      if (newTab) await harness.controller.activateForNewTab(owner, () => assert.fail('dismissed'))
      else await harness.controller.activateSurface(owner)
      const request = harness.overlayRequests[0]
      const selectsDocumentUrl = !newTab && /^(https?|file|blob):/.test(url)
      assert.equal(request.initialValue, selectsDocumentUrl ? url : '', url)
      assert.equal(request.selectInitialText, selectsDocumentUrl, url)
      assert.equal(harness.sessionBegins[0].opensNewTab, newTab, url)
      assert.deepEqual(request.suggestions,
        selectsDocumentUrl ? [] : harness.sessionBegins[0].defaultActions, url)
      assert.deepEqual(request.defaultActions,
        harness.sessionBegins[0].defaultActions, 'Native clear-to-empty actions must survive a prefilled URL')
      assert.equal(harness.surfaceCalls.some(call => call.startsWith('navigate:')), false)
      assert.equal(harness.lifecycle.isOpen(), false)
      assert.equal(harness.inputUnsubscribes, 1)
    }
  }
})

test('editing a blank split fills it, but Cmd+T over that split still creates a new tab', async () => {
  for (const newTab of [false, true]) {
    const harness = createHarness()
    const owner = {}
    harness.controller.update(owner, harness.binding({ currentUrl: 'about:blank', nativeTargetCellId: 'split-right' }))
    if (newTab) await harness.controller.activateForNewTab(owner, () => {})
    else await harness.controller.activateSurface(owner)
    const session = harness.sessionBegins[0]
    await session.performDefaultAction?.('new-terminal', false)
    assert.equal(harness.defaultActionContexts[0].replaceBlankTab === true, !newTab)
    assert.equal(session.opensNewTab, newTab)
  }
})

test('split picker cancels its placeholder once on Escape, outside dismissal, or native failure', async () => {
  for (const response of [
    { action: 'cancel' as const },
    { action: 'cancel' as const, restorePageFocus: false },
    { action: 'fallback' as const },
  ]) {
    const h = createHarness({ overlayResponse: response })
    const owner = {}
    let cancellations = 0
    h.controller.update(owner, h.binding({ currentUrl: 'about:blank' }))
    await h.controller.activateForSplit(owner, 7, async () => { cancellations++ })
    assert.equal(h.overlayRequests[0].actionsTabEnabled, false)
    assert.equal(h.overlayRequests[0].placeholder, 'Search or enter URL')
    h.controller.release(owner)
    assert.equal(cancellations, 1)
    assert.deepEqual(h.contentViewCalls, ['blur'], 'never refocus the cancelled blank guest')
  }
})

test('split picker cancellation owns only the old prompt across target changes and late responses', async () => {
  const response = deferred<OmnibarOverlayShowResponse>()
  const h = createHarness({ overlayResponse: response.promise })
  const owner = {}
  let cancellations = 0
  h.controller.update(owner, h.binding({ currentUrl: 'about:blank' }))
  const opening = h.controller.activateForSplit(owner, 7, async () => { cancellations++ })
  h.controller.update(owner, h.binding({ activeTabId: 8, webContents: { ...h.webContents, id: 43 } }))
  assert.equal(cancellations, 1)
  response.resolve({ action: 'submit', value: 'https://late.test/' })
  await opening
  assert.equal(cancellations, 1)
  assert.deepEqual(h.responses, [])
})

test('refocusing the same split picker keeps its placeholder until dismissal', async () => {
  const response = deferred<OmnibarOverlayShowResponse>()
  const h = createHarness({ overlayResponse: response.promise })
  const owner = {}
  let cancellations = 0
  h.controller.update(owner, h.binding({ currentUrl: 'about:blank' }))
  const opening = h.controller.activateForSplit(owner, 7, async () => { cancellations++ })
  assert.equal(await h.controller.activateSurface(owner), true)
  assert.equal(cancellations, 0)
  assert.equal(h.overlayRequests.length, 1)
  response.resolve({ action: 'cancel' })
  await opening
  assert.equal(cancellations, 1)
})

test('Cmd+T replacing a split picker waits for its cancellation and targets the surviving pane', async () => {
  const response = deferred<OmnibarOverlayShowResponse>()
  const closing = deferred<void>()
  const h = createHarness({ overlayResponse: response.promise })
  const owner = {}
  let cancellations = 0
  h.controller.update(owner, h.binding({ currentUrl: 'about:blank' }))
  const split = h.controller.activateForSplit(owner, 7, async () => {
    cancellations++
    await closing.promise
    h.controller.update(owner, h.binding({ activeTabId: 8, webContents: { ...h.webContents, id: 43 } }))
  })
  const newTab = h.controller.activateForNewTab(owner, () => {})
  assert.equal(cancellations, 1)
  assert.equal(h.overlayRequests.length, 1)
  closing.resolve()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.overlayRequests.length, 2)
  assert.equal(h.overlayRequests[1].targetTabId, 8)
  assert.equal(h.sessionBegins[1].opensNewTab, true)
  response.resolve({ action: 'cancel' })
  await Promise.all([split, newTab])
  assert.equal(cancellations, 1)
})

test('release during native availability checks cancels a split that never opened', async () => {
  const available = deferred<boolean>()
  const h = createHarness({ overlayAvailable: available.promise })
  const owner = {}
  let cancellations = 0
  h.controller.update(owner, h.binding({ currentUrl: 'about:blank' }))
  const split = h.controller.activateForSplit(owner, 7, async () => { cancellations++ })
  h.controller.release(owner)
  assert.equal(cancellations, 1)
  available.resolve(true)
  await split
  assert.equal(cancellations, 1)
  assert.deepEqual(h.overlayRequests, [])
})

test('accepted split selections survive reentrant lifecycle cleanup while rejected selections cancel', async () => {
  for (const accepted of [false, true]) {
    const completion = deferred<boolean>()
    const h = createHarness({
      overlayResponse: { action: 'submit', value: 'https://chosen.test/' },
      handleResponse: () => completion.promise,
    })
    const owner = {}
    let cancellations = 0
    h.controller.update(owner, h.binding({ currentUrl: 'about:blank' }))
    const opening = h.controller.activateForSplit(owner, 7, async () => { cancellations++ })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(h.responses.length, 1)
    h.controller.release(owner)
    assert.equal(cancellations, 0, 'do not close while a navigation/action is being accepted')
    completion.resolve(accepted)
    await opening
    assert.equal(cancellations, accepted ? 0 : 1)
  }
})

test('failed submission and unavailable or mismatched split surfaces cancel instead of leaking a blank pane', async () => {
  for (const mode of ['throw', 'unavailable', 'wrong-target'] as const) {
    const h = createHarness({
      overlayAvailable: mode !== 'unavailable',
      handleResponse: async () => { throw new Error('navigation rejected') },
    })
    const owner = {}
    let cancellations = 0
    h.controller.update(owner, h.binding({ currentUrl: 'about:blank' }))
    await h.controller.activateForSplit(owner, mode === 'wrong-target' ? 8 : 7, async () => { cancellations++ })
    assert.equal(cancellations, 1)
  }
})

test('editing the current address after a launch palette clears its new-tab destination', async () => {
  const harness = createHarness()
  const owner = {}
  const destinations: string[] = []
  harness.controller.update(owner, harness.binding())
  assert.equal(await harness.controller.activateForNewTab(owner, url => destinations.push(url)), true)
  assert.equal(await harness.controller.activateSurface(owner), true)
  const begin = harness.sessionBegins.at(-1)!
  assert.equal(begin.opensNewTab, false)
  assert.equal(begin.currentUrl, 'https://example.test/path')
  begin.navigate('https://edited.example/')
  assert.deepEqual(destinations, [])
})

test('a newer address activation cancels an in-flight new-tab palette', async () => {
  const availability = deferred<boolean>()
  const harness = createHarness({ overlayAvailable: availability.promise })
  const owner = {}
  harness.controller.update(owner, harness.binding())
  const launch = harness.controller.activateForNewTab(owner, () => assert.fail('stale launch callback'))
  const address = harness.controller.activateSurface(owner)
  availability.resolve(true)
  assert.equal(await launch, false)
  assert.equal(await address, true)
  assert.equal(harness.overlayRequests.length, 1)
  assert.equal(harness.sessionBegins.at(-1)?.opensNewTab, false)
})

test('update reuses one focused host without searching before typing', () => {
  const harness = createHarness()
  const owner = {}

  harness.controller.update(owner, harness.binding())
  harness.controller.update(owner, harness.binding({
    searchProvider: {
      id: 'bing',
      name: 'Bing',
      searchUrlTemplate: 'https://www.bing.com/search?q={searchTerms}',
    },
  }))
  harness.controller.update(owner, harness.binding({
    currentUrl: 'https://example.test/next',
  }))

  assert.equal(harness.focusedHostCreations, 1)
  assert.equal(harness.focusedUpdates.length, 3)
  assert.deepEqual(harness.focusedUpdates.at(-1), {
    acceptsFocusRequests: true,
    activate: harness.focusedUpdates[0]?.activate,
    enabled: true,
    targetTabId: 7,
    webContentsId: 42,
  })
  assert.deepEqual(harness.searchDescriptions, [])
  assert.deepEqual(harness.prefetches, [])
})

test('activation binds search policy to the selected surface instead of the last updated surface', async () => {
  const harness = createHarness({
    searchProviderForWebContentsId: (webContentsId) => webContentsId === 43
      ? {
          id: 'bing',
          name: 'Bing',
          searchUrlTemplate: 'https://www.bing.com/search?q={searchTerms}',
        }
      : DEFAULT_SEARCH_PROVIDER,
  })
  const googleOwner = {}
  const bingOwner = {}

  harness.controller.update(googleOwner, harness.binding())
  harness.controller.update(bingOwner, harness.binding({
    activeTabId: 8,
    webContents: {
      ...harness.webContents,
      id: 43,
    },
  }))

  assert.equal(await harness.controller.activateSurface(googleOwner), true)

  assert.deepEqual(harness.searchDescriptions, ['Google Search'])
  assert.equal(harness.sessionBegins[0]?.searchProvider.name, 'Google')
})

test('activation owns launch, lifecycle, session, and interaction orchestration', async () => {
  const harness = createHarness({ streamingAvailable: true })
  const owner = {}
  harness.controller.update(owner, harness.binding({
    nativeTargetCellId: 'cell-7',
    sourceNativeLayoutRevision: 19,
  }))

  assert.equal(await harness.controller.activateSurface(owner), true)

  assert.equal(harness.sessionBegins.length, 1)
  const sessionBegin = harness.sessionBegins[0]
  assert.ok(sessionBegin)
  assert.equal(sessionBegin.activeTabId, 7)
  assert.equal(sessionBegin.currentUrl, 'https://example.test/path')
  assert.equal(sessionBegin.initialValue, 'https://example.test/path')
  assert.equal(sessionBegin.canUseStreamingSession, true)
  assert.equal(sessionBegin.webContents, harness.webContents)
  assert.equal(sessionBegin.isPromptCurrent(sessionBegin.promptId), false)
  sessionBegin.captureSearch()
  sessionBegin.focusChat()
  sessionBegin.navigate('https://radius.test/')
  sessionBegin.reload?.()
  await sessionBegin.share?.()
  sessionBegin.openPageSearch('docs')
  await sessionBegin.switchToTab?.(19)
  assert.equal(harness.searchCaptures, 1)
  assert.equal(harness.surfaceCalls.includes('focus-chat:7'), true)
  assert.equal(
    harness.surfaceCalls.includes('navigate:7:https://radius.test/'),
    true,
  )
  assert.deepEqual(sessionBegin.readTabs(), [])
  assert.equal(harness.surfaceCalls.includes('reload:7'), true)
  assert.equal(harness.surfaceCalls.includes('share'), true)
  assert.equal(harness.surfaceCalls.includes('page-search:docs'), true)
  assert.equal(harness.surfaceCalls.includes('switch:19'), true)

  assert.deepEqual(harness.overlayRequests, [{
    actions: [filePickerAction(sessionBegin.promptId), tabSearchAction(sessionBegin.promptId)],
    actionsTabEnabled: true,
    initialActionsMode: false,
    promptId: sessionBegin.promptId,
    targetTabId: 7,
    targetCellId: 'cell-7',
    sourceNativeLayoutRevision: 19,
    anchorRect: { x: 10, y: 20, width: 600, height: 456 },
    initialValue: 'https://example.test/path',
    selectInitialText: true,
    placeholder: 'Search or enter URL. Tab for actions',
    accentColor: '#123456',
    scope: null,
    suggestions: [],
    defaultActions: sessionBegin.defaultActions,
  }])
  assert.deepEqual(harness.startedPrompts, [sessionBegin.promptId])
  assert.deepEqual(harness.inputEvents, [{
    promptId: sessionBegin.promptId,
    type: 'input',
    value: 'radius browser',
  }])
  assert.deepEqual(harness.responses, [{
    promptId: sessionBegin.promptId,
    response: { action: 'submit', value: 'radius browser' },
  }])
  assert.deepEqual(harness.sessionFinishes, [sessionBegin.promptId])
  assert.equal(harness.lifecycle.isOpen(), false)
  assert.equal(harness.inputUnsubscribes, 1)
  assert.deepEqual(harness.contentViewCalls, ['blur', 'focus-guest'])
  assert.equal(harness.surfaceCalls[0], 'measure-launch')
  assert.equal(
    harness.recordedEvents.some((event) =>
      event.name === 'addressBar.nativeOmnibar.pageFocusSuspended' &&
      event.data?.webContentsId === 42),
    true,
  )
  assert.equal(
    harness.recordedEvents.some((event) =>
      event.name === 'addressBar.nativeOmnibar.pageFocusRestored' &&
      event.data?.webContentsId === 42),
    true,
  )
  assert.equal(
    harness.recordedEvents.some((event) =>
      event.name === 'addressBar.nativeOmnibar.start'),
    true,
  )
})

test('integrated activation does not require legacy DOM presentation geometry', async () => {
  const harness = createHarness()
  const owner = {}
  harness.controller.update(owner, harness.binding({
    measureLegacyFallbackPresentation: undefined,
  }))

  assert.equal(await harness.controller.activateSurface(owner), true)

  assert.equal(harness.overlayRequests.length, 1)
  assert.equal(harness.overlayRequests[0]?.anchorRect, undefined)
  assert.equal(harness.overlayRequests[0]?.accentColor, undefined)
  assert.equal(harness.surfaceCalls.includes('measure-launch'), false)
  assert.equal(harness.sessionBegins.length, 1)
})

test('an unavailable native overlay falls back to the surface focus port', async () => {
  const harness = createHarness({ overlayAvailable: false })
  const owner = {}
  harness.controller.update(owner, harness.binding())

  assert.equal(await harness.controller.activateSurface(owner), true)

  assert.deepEqual(harness.overlayRequests, [])
  assert.deepEqual(harness.sessionBegins, [])
  assert.equal(harness.surfaceCalls.includes('measure-launch'), false)
  assert.equal(harness.surfaceCalls.includes('focus-fallback'), true)
  assert.equal(
    harness.recordedEvents.some((event) =>
      event.name === 'addressBar.htmlFallback.focused' && event.data?.focused === true),
    true,
  )
})

test('release disposes the focused host and fences an in-flight and future activation', async () => {
  const availability = deferred<boolean>()
  const harness = createHarness({ overlayAvailable: availability.promise })
  const owner = {}
  harness.controller.update(owner, harness.binding())

  const inFlightActivation = harness.controller.activateSurface(owner)
  assert.equal(harness.controller.release(owner, 'test-release'), true)
  availability.resolve(true)

  assert.equal(await inFlightActivation, false)
  assert.deepEqual(harness.focusedDisposals, ['test-release'])
  assert.deepEqual(harness.searchProviderReleases, [owner])
  assert.deepEqual(harness.sessionBegins, [])
  assert.deepEqual(harness.overlayRequests, [])
  assert.equal(harness.surfaceCalls.includes('focus-fallback'), false)
  assert.equal(await harness.controller.activateSurface(owner), false)
  assert.equal(harness.controller.release(owner), false)
})


test('empty-window new-tab picker stays window-owned until a destination is chosen', async () => {
  const h = createHarness({ streamingAvailable: false })
  const owner = {}, destinations: string[] = []
  const empty = h.binding({ activeTabId: null, webContents: null, currentUrl: '', emptyWindow: true })
  h.controller.update(owner, empty)
  assert.equal(await h.controller.activateForNewTab(owner, url => destinations.push(url)), true)
  assert.equal(h.overlayRequests.at(-1)?.targetTabId, undefined)
  assert.equal(h.overlayRequests.at(-1)?.initialValue, '')
  assert.deepEqual(destinations, [])
  const begin = h.sessionBegins.at(-1)!
  assert.equal(begin.opensNewTab, true)
  begin.navigate('https://chosen.test/')
  assert.deepEqual(destinations, ['https://chosen.test/'])
})

test('empty-window picker cancellation and reactivation do not navigate', async () => {
  const h = createHarness()
  const owner = {}
  h.controller.update(owner, h.binding({ activeTabId: null, webContents: null, currentUrl: '', emptyWindow: true }))
  for (let i = 0; i < 2; i++) {
    assert.equal(await h.controller.activateForNewTab(owner, () => assert.fail('cancelled picker navigated')), true)
  }
})


test('empty picker uses profile autocomplete without giving the hidden source page focus or a tab target', async () => {
  const response = deferred<OmnibarOverlayShowResponse>()
  const provider = { ...DEFAULT_SEARCH_PROVIDER, name: 'Profile Search' }
  const h = createHarness({ overlayResponse: response.promise,
    searchProviderForWebContentsId: id => id === 100 ? provider : null })
  const owner = {}
  const binding = h.binding({ activeTabId: null, webContents: null, currentUrl: '', emptyWindow: true })
  h.controller.update(owner, binding)
  assert.equal(h.autocompleteSources.length, 0, 'create only when opening the picker')
  const opening = h.controller.activateForNewTab(owner, () => assert.fail('cancel navigated'))
  const begin = h.sessionBegins[0]
  assert.equal(begin.webContents, h.autocompleteSources[0])
  assert.equal(begin.activeTabId, null)
  assert.equal(begin.searchProvider, provider)
  assert.equal(begin.canUseStreamingSession, true)
  assert.equal(h.overlayRequests[0].targetTabId, undefined)
  h.controller.update(owner, binding)
  assert.deepEqual(h.destroyedAutocompleteSources, [])
  response.resolve({ action: 'cancel' })
  await opening
  assert.deepEqual(h.destroyedAutocompleteSources, [100])
  assert(!h.surfaceCalls.some(call => call.startsWith('focus-changed:100:')))
  assert(!h.contentViewCalls.includes('focus-guest'))
})

test('empty picker retains autocomplete through a native submission that changes the target', async () => {
  const submitted = deferred<boolean>()
  const response = deferred<OmnibarOverlayShowResponse>()
  const h = createHarness({ overlayResponse: response.promise, handleResponse: () => submitted.promise })
  const owner = {}
  h.controller.update(owner, h.binding({ activeTabId: null, webContents: null, currentUrl: '', emptyWindow: true }))
  const opening = h.controller.activateForNewTab(owner, () => {})
  response.resolve({ action: 'submit', value: 'https://history.test/' })
  await new Promise(resolve => setImmediate(resolve))
  h.controller.update(owner, h.binding())
  assert.deepEqual(h.destroyedAutocompleteSources, [], 'native openSelection still uses the source')
  submitted.resolve(true)
  await opening
  assert.deepEqual(h.destroyedAutocompleteSources, [100])
})

test('releasing an empty picker destroys its source even before the overlay responds', async () => {
  const response = deferred<OmnibarOverlayShowResponse>()
  const h = createHarness({ overlayResponse: response.promise })
  const owner = {}
  h.controller.update(owner, h.binding({ activeTabId: null, webContents: null, currentUrl: '', emptyWindow: true }))
  const opening = h.controller.activateForNewTab(owner, () => {})
  h.controller.release(owner)
  assert.deepEqual(h.destroyedAutocompleteSources, [100])
  response.resolve({ action: 'cancel' })
  await opening
  assert.deepEqual(h.destroyedAutocompleteSources, [100])
})
