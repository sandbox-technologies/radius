import assert from 'node:assert/strict'
import test from 'node:test'

import type { BrowserShellChatHostState } from '../../src/renderer/features/chat/host/browser-shell-chat-host-state.ts'
import type { NativeBrowserShellTabsSourceSnapshot } from '../../src/renderer/features/native-shell/native-browser-shell-tabs-source.ts'
import type { RendererProfilesSnapshot } from '../../src/renderer/features/profiles/state/renderer-profiles-store.ts'
import type { AppearanceSnapshot } from '../../src/shared/appearance/contracts.ts'
import {
  RendererChatInternalPageRuntimeService,
  type RendererChatInternalPageRuntimeDependencies,
} from '../../src/renderer/features/tabs/runtime/renderer-chat-internal-page-runtime-service.ts'
import type { RendererChatInternalPageBridgeInput } from '../../src/renderer/features/tabs/runtime/renderer-chat-internal-page-bridge-service.ts'

function mutableSource<T>(initial: T) {
  let snapshot = initial
  let listener: (() => void) | null = null
  let releases = 0
  return {
    getSnapshot: () => snapshot,
    captureListener: () => listener,
    publish: (next: T) => {
      snapshot = next
      listener?.()
    },
    releases: () => releases,
    subscribe: (nextListener: () => void) => {
      listener = nextListener
      return () => {
        releases += 1
        if (listener === nextListener) listener = null
      }
    },
  }
}

test('chat internal-page runtime projects service stores without a React lifecycle', () => {
  const webContents = { id: 7, url: 'radius://chat/?id=chat-7', isDestroyed: false }
  const tab = {
    tabId: 7,
    url: webContents.url,
    title: 'Chat seven',
    active: true,
  }
  const tabSource = mutableSource({
    activeTabId: 7,
    tabs: [tab],
    getWebContentsById: (tabId: number | null | undefined) => (
      tabId === 7 ? webContents : null
    ),
  } as unknown as NativeBrowserShellTabsSourceSnapshot)
  const appearance = mutableSource<AppearanceSnapshot>({
    preference: 'system',
    resolvedTheme: 'light',
    revision: 1,
  })
  const profiles = mutableSource({
    ready: true,
    currentProfile: {
      id: 'profile-1',
      name: 'Profile',
      avatar: '',
      partition: 'persist:profile-1',
      createdAtMs: 1,
      allowChromeHistory: true,
      allowChromeSettings: true,
      allowChromeWebUI: true,
    },
    profiles: [],
  } as RendererProfilesSnapshot)
  const chatState = mutableSource({
    activeBrowserViewContext: {
      id: 'tab-slot:slot-7',
      slotId: 'slot-7',
      focusedBrowserTabId: 7,
      visibleBrowserTabIds: [7],
    },
    browserTabs: [{ tabId: 7, title: 'Chat seven', url: webContents.url, active: true }],
    conversationFaviconStatusById: {},
    pendingSeedByBrowserTabId: {},
    pendingSeedHtmlContentByBrowserTabId: {},
    pendingSeedImageAttachmentsByBrowserTabId: {},
    pendingSeedMentionContextsByBrowserTabId: {},
    runtimeSelectionRevision: 3,
  } as unknown as BrowserShellChatHostState)
  const updates: RendererChatInternalPageBridgeInput[] = []
  const releasedOwners: object[] = []
  let capturedRefresh: (() => void) | null = null
  let titleListeners = 0
  const dependencies = {
    appearance,
    available: () => true,
    bridge: {
      update: (_owner: object, input: RendererChatInternalPageBridgeInput) => {
        updates.push(input)
      },
      release: (owner: object) => {
        releasedOwners.push(owner)
        // Cleanup may synchronously publish chat state; it must not reinstall
        // a bridge belonging to the lifetime that is being stopped.
        chatState.publish({ ...chatState.getSnapshot(), runtimeSelectionRevision: 99 })
        // Simulate a listener already captured by an in-flight notification.
        capturedRefresh?.()
      },
    },
    chatState,
    profiles,
    subscribeTitles: () => {
      titleListeners++
      return () => { titleListeners-- }
    },
    staticDeps: {},
  } as unknown as RendererChatInternalPageRuntimeDependencies
  const service = new RendererChatInternalPageRuntimeService(dependencies)
  const owner = {}
  const focusRequests: number[] = []

  service.bind(owner, {
    source: tabSource,
    focusContentViewGuestForTab: (tabId) => {
      focusRequests.push(tabId)
      return true
    },
    setDefaultChatEffort: async () => ({}),
    setDefaultChatPermissions: async () => ({}),
  })

  assert.equal(titleListeners, 1)
  assert.equal(updates.length, 1)
  assert.equal(updates[0]?.activeTab, tab)
  assert.equal(updates[0]?.activeWebContents, webContents)
  assert.equal(updates[0]?.runtimeSelectionRevision, 3)
  assert.equal(updates[0]?.deps.currentProfileId, 'profile-1')
  assert.equal(updates[0]?.deps.appearanceSnapshot.resolvedTheme, 'light')
  assert.equal(updates[0]?.deps.focusContentViewGuestForTab(7), true)
  assert.deepEqual(focusRequests, [7])

  profiles.publish({
    ...profiles.getSnapshot(),
    currentProfile: {
      ...profiles.getSnapshot().currentProfile!,
      offTheRecord: true,
    },
  })
  assert.equal(updates.at(-1)?.deps.profilePayload.offTheRecord, true)
  assert.equal(updates.at(-1)?.deps.appearanceSnapshot.resolvedTheme, 'dark')

  chatState.publish({
    ...chatState.getSnapshot(),
    runtimeSelectionRevision: 4,
  })
  assert.equal(updates.at(-1)?.runtimeSelectionRevision, 4)

  assert.equal(service.release({}), false)
  capturedRefresh = chatState.captureListener()
  const updateCountBeforeRelease = updates.length
  assert.equal(service.release(owner), true)
  assert.equal(titleListeners, 0)
  assert.equal(updates.length, updateCountBeforeRelease)
  assert.deepEqual(releasedOwners, [owner])
  assert.equal(tabSource.releases(), 1)
  assert.equal(appearance.releases(), 1)
  assert.equal(chatState.releases(), 1)
  assert.equal(profiles.releases(), 1)
})
