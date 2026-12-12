import assert from 'node:assert/strict'
import test from 'node:test'

import { RendererNativePaneSurfaceService } from '../../src/renderer/features/native-shell/renderer-native-pane-surface-service.ts'
import { buildTerminalPopoutPageUrl } from '../../src/shared/internal-pages/urls.ts'
import type { TerminalTabDisplayState } from '../../src/renderer/features/terminal/terminal-tab-display-store.ts'

function mutableSource<T>(initial: T) {
  let snapshot = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    set(next: T) {
      snapshot = next
      for (const listener of listeners) listener()
    },
    listenerCount: () => listeners.size,
  }
}

function createFixture() {
  const settings = mutableSource({ preferences: { bookmarkBarVisibility: 'newtab' } })
  const chat = mutableSource({
    activeConversationIdByBrowserTabId: {} as Record<number, string | undefined>,
    conversationsByScopeId: {} as Record<string, Array<{ id: string; lastMessageAt?: number }>>,
    conversationHistoryByScopeId: {} as Record<string, Array<{ id: string; lastMessageAt?: number }>>,
    projectsById: {},
  })
  const extras = new Map<number, { projectPath?: string }>()
  const extrasListeners = new Set<() => void>()
  const tabExtras = {
    getExtras: (tabId: number) => extras.get(tabId),
    subscribe: (listener: () => void) => {
      extrasListeners.add(listener)
      return () => extrasListeners.delete(listener)
    },
  }
  const zoomIndicators = new Map<number, {
    sequence: number
    command: 'in'
    zoomPercent: number
    occurredAtMs: number
  }>()
  const zoomListeners = new Set<() => void>()
  const pageZoom = {
    getIndicator: (tabId: number | null) => tabId === null
      ? null
      : zoomIndicators.get(tabId) ?? null,
    subscribe: (listener: () => void) => {
      zoomListeners.add(listener)
      return () => zoomListeners.delete(listener)
    },
  }
  const terminalDisplay = mutableSource<ReadonlyMap<number, TerminalTabDisplayState>>(new Map())
  const service = new RendererNativePaneSurfaceService(
    settings,
    chat,
    tabExtras,
    pageZoom,
    terminalDisplay,
  )
  return {
    chat,
    extras,
    extrasListeners,
    pageZoom,
    service,
    settings,
    terminalDisplay,
    zoomIndicators,
    zoomListeners,
  }
}

function target(overrides: Partial<{
  loadProgress: number
  loading: boolean
  tabId: number
  title: string
  url: string
}> = {}) {
  return {
    loadProgress: 1,
    loading: false,
    tabId: 7,
    title: 'New Chat',
    url: 'radius://newtab/',
    ...overrides,
  }
}

test('native pane surfaces preserve bookmark visibility semantics without React', () => {
  const fixture = createFixture()

  assert.deepEqual(fixture.service.getPresentation(target()), {
    addressBar: {
      displayPathLabel: null,
      displayPathLabelTrailingSlash: false,
      displaySubtitle: null,
      displayTitle: null,
      loadProgress: 1,
      loading: false,
      url: 'radius://newtab/',
      zoomCommand: null,
      zoomOccurredAtMs: null,
      zoomPercent: null,
      zoomSequence: null,
    },
    bookmarksVisible: true,
  })
  assert.equal(
    fixture.service.getPresentation(target({
      title: 'Example',
      url: 'https://example.com',
    })).bookmarksVisible,
    false,
  )

  fixture.chat.set({
    activeConversationIdByBrowserTabId: { 7: 'conversation-7' },
    conversationsByScopeId: {
      scope: [{ id: 'conversation-7', lastMessageAt: 1 }],
    },
    conversationHistoryByScopeId: {},
    projectsById: {},
  })
  assert.equal(
    fixture.service.getPresentation(target()).bookmarksVisible,
    false,
  )

  fixture.settings.set({ preferences: { bookmarkBarVisibility: 'always' } })
  assert.equal(
    fixture.service.getPresentation(target({ url: 'https://example.com' })).bookmarksVisible,
    true,
  )
})

test('native pane surface subscriptions are shared and released', () => {
  const fixture = createFixture()
  let notifications = 0
  const unsubscribe = fixture.service.subscribe(() => { notifications += 1 })

  assert.equal(fixture.settings.listenerCount(), 1)
  assert.equal(fixture.chat.listenerCount(), 1)
  assert.equal(fixture.extrasListeners.size, 1)
  assert.equal(fixture.zoomListeners.size, 1)
  assert.equal(fixture.terminalDisplay.listenerCount(), 1)

  fixture.settings.set({ preferences: { bookmarkBarVisibility: 'always' } })
  assert.equal(fixture.service.getSnapshot(), 1)
  assert.equal(notifications, 1)

  unsubscribe()
  assert.equal(fixture.settings.listenerCount(), 0)
  assert.equal(fixture.chat.listenerCount(), 0)
  assert.equal(fixture.extrasListeners.size, 0)
  assert.equal(fixture.zoomListeners.size, 0)
  assert.equal(fixture.terminalDisplay.listenerCount(), 0)
})

test('native pane surfaces derive address presentation without a mounted top bar', () => {
  const fixture = createFixture()
  fixture.zoomIndicators.set(7, {
    sequence: 3,
    command: 'in',
    zoomPercent: 125,
    occurredAtMs: 1_788_552_000_000,
  })

  assert.deepEqual(fixture.service.getPresentation(target({
    loadProgress: 0.42,
    loading: true,
    title: 'Example Inbox',
    url: 'https://example.com/inbox',
  })).addressBar, {
    displayPathLabel: 'Example Inbox',
    displayPathLabelTrailingSlash: false,
    displaySubtitle: null,
    displayTitle: null,
    loadProgress: 0.42,
    loading: true,
    url: 'https://example.com/inbox',
    zoomCommand: 'in',
    zoomOccurredAtMs: 1_788_552_000_000,
    zoomPercent: 125,
    zoomSequence: 3,
  })

  assert.equal(fixture.service.getPresentation(target({
    title: '',
    url: 'radius://chat/',
  })).addressBar.displayTitle, 'New Chat')
})

test('terminal address chrome follows each pane current folder without using its command title', () => {
  const fixture = createFixture()
  const url = buildTerminalPopoutPageUrl({
    scopeId: 'project', conversationId: 'terminal', terminalInstanceId: 'terminal-1',
    projectPath: '/tmp/untitled folder', projectLabel: 'untitled folder',
  })
  const tab = target({ title: 'vim README.md', url })
  const before = fixture.service.getPresentation(tab).addressBar
  assert.equal(before.displayTitle, 'Terminal')
  assert.equal(before.displaySubtitle, 'untitled folder')
  assert.equal(before.url, url, 'Presentation does not replace the navigation address')
  assert.equal(before.displayPathLabel, null)
  let updates = 0
  const unsubscribe = fixture.service.subscribe(() => { updates += 1 })
  fixture.terminalDisplay.set(new Map([
    [7, { title: 'vim README.md', cliAppId: null, cwd: '/tmp/untitled folder/src', sessionProjectPath: '/tmp/untitled folder' }],
    [8, { title: 'Other command', cliAppId: null, cwd: '/tmp/other/tests', sessionProjectPath: '/tmp/other' }],
  ]))
  assert.equal(updates, 1)
  assert.equal(fixture.service.getPresentation(tab).addressBar.displaySubtitle, 'src')
  assert.equal(fixture.service.getPresentation(target({ tabId: 8, url })).addressBar.displaySubtitle, 'tests')
  assert.equal(fixture.service.getPresentation(tab).addressBar.displayTitle, 'Terminal')
  fixture.terminalDisplay.set(new Map([
    [7, { title: 'vim README.md', cliAppId: null, cwd: '/tmp/untitled folder/docs' }],
  ]))
  assert.equal(updates, 2)
  assert.equal(fixture.service.getPresentation(tab).addressBar.displaySubtitle, 'docs')
  assert.equal(fixture.service.getPresentation(target({ url: 'https://example.test' })).addressBar.displayTitle, null)
  assert.equal(fixture.service.getPresentation(target({ url: 'radius://chat/' })).addressBar.displayTitle, 'New Chat')
  fixture.terminalDisplay.set(new Map())
  assert.equal(fixture.service.getPresentation(tab).addressBar.displaySubtitle, 'untitled folder')
  unsubscribe()
  assert.equal(fixture.terminalDisplay.listenerCount(), 0)
})
