import {
  resolveChatLinkNavigationTarget,
  type ChatLinkNavigationTarget,
} from '@shared/chat/link-navigation'
import { flattenLeaves, type TabSlotNode } from './tab-slots'
import { parseSubagentPageUrl } from '@shared/chat/chat-url'

interface ChatLinkTab {
  tabId: number
}

interface ChatLinkSplitSlot {
  root: TabSlotNode
}

interface ChatLinkWebContents extends EventTarget {
  readonly url?: string
  loadURL: (url: string) => unknown
}

interface ChatLinkCompanionOwnership {
  tabId: number
  handle: ChatLinkWebContents
  lastRoutedUrl: string
  expectedStarts: string[]
  startedNavigation: { url: string; sameDocument: boolean } | null
  events: AbortController
}

interface ChatLinkNavigationEvent extends Event {
  isMainFrame?: boolean
  isSameDocument?: boolean
  url?: string
  validatedURL?: string
}

export interface ChatLinkNavigationState {
  readonly lifetime: AbortController
  readonly ownedCompanionBySourceTabId: Map<number, ChatLinkCompanionOwnership>
  readonly pendingOpenBySourceTabId: Map<number, Promise<number | null>>
  disposed: boolean
}

export function createChatLinkNavigationState(): ChatLinkNavigationState {
  return {
    ownedCompanionBySourceTabId: new Map(),
    lifetime: new AbortController(),
    pendingOpenBySourceTabId: new Map(),
    disposed: false,
  }
}

export function disposeChatLinkNavigationState(state: ChatLinkNavigationState): void {
  state.disposed = true
  state.lifetime.abort()
  for (const companion of state.ownedCompanionBySourceTabId.values()) companion.events.abort()
  state.ownedCompanionBySourceTabId.clear()
  state.pendingOpenBySourceTabId.clear()
}

export interface OpenChatLinkInTabsDeps<Handle extends ChatLinkWebContents> {
  subscribeTabs?: (listener: () => void) => () => void
  tabs: readonly ChatLinkTab[]
  splitSlots: readonly ChatLinkSplitSlot[]
  getWebContentsById: (tabId: number) => Handle | null
  switchTab: (tabId: number, options: { focusedCellId: string }) => Promise<unknown>
  splitTabWithTab: (tabId: number, direction: 'right', options: { anchorTabId: number }) => Promise<void>
  splitTabWithUrl: (
    url: string,
    direction: 'right',
    options: { anchorTabId: number },
  ) => Promise<number | null>
  onCompanionNavigationError?: (error: unknown) => void
}

function routedUrlKey(rawUrl: string | undefined, fallbackUrl: string): string {
  const url = rawUrl?.trim() || fallbackUrl
  return resolveChatLinkNavigationTarget(url)?.url ?? url
}

function forgetCompanion(state: ChatLinkNavigationState, sourceTabId: number): void {
  state.ownedCompanionBySourceTabId.get(sourceTabId)?.events.abort()
  state.ownedCompanionBySourceTabId.delete(sourceTabId)
}

function trackCompanion(
  state: ChatLinkNavigationState,
  sourceTabId: number,
  sourceHandle: ChatLinkWebContents,
  tabId: number,
  handle: ChatLinkWebContents,
  initialUrl: string,
): void {
  // The split reply can arrive between navigation start and commit, while
  // the renderer handle still reports the bootstrap blank document.
  const createdUrl = routedUrlKey(handle.url === 'about:blank' ? undefined : handle.url, initialUrl)
  let awaitingInitialCommit = createdUrl === routedUrlKey(initialUrl, initialUrl)
  const companion: ChatLinkCompanionOwnership = {
    tabId,
    handle,
    lastRoutedUrl: createdUrl,
    expectedStarts: [createdUrl],
    startedNavigation: null,
    events: new AbortController(),
  }
  state.ownedCompanionBySourceTabId.set(sourceTabId, companion)
  const options = { signal: companion.events.signal }
  const forget = () => forgetCompanion(state, sourceTabId)

  handle.addEventListener('did-start-navigation', (event: ChatLinkNavigationEvent) => {
    if (event.isMainFrame !== true || !event.url) return
    const url = routedUrlKey(event.url, event.url)
    awaitingInitialCommit = false
    const expectedIndex = companion.expectedStarts.indexOf(url)
    if (expectedIndex === -1) {
      forget()
      return
    }
    // A newer click may supersede an earlier load before it starts.
    companion.expectedStarts.splice(0, expectedIndex + 1)
    companion.startedNavigation = { url, sameDocument: event.isSameDocument === true }
  }, options)

  const commit = (event: ChatLinkNavigationEvent) => {
    if (event.isMainFrame !== true || !event.url) return
    const started = companion.startedNavigation
    if (awaitingInitialCommit && !started && event.type === 'did-navigate' &&
        routedUrlKey(event.url, event.url) === createdUrl && companion.expectedStarts.length === 1) {
      awaitingInitialCommit = false
      companion.expectedStarts.length = 0
      return
    }
    if (!started || started.sameDocument !== (event.type === 'did-navigate-in-page')) {
      forget()
      return
    }
    // A server redirect commits its final URL without a second start event.
    companion.lastRoutedUrl = routedUrlKey(event.url, event.url)
    companion.startedNavigation = null
  }
  handle.addEventListener('did-navigate', commit, options)
  handle.addEventListener('did-navigate-in-page', commit, options)
  handle.addEventListener('did-fail-load', (event: ChatLinkNavigationEvent) => {
    const url = event.validatedURL ?? event.url
    if (event.isMainFrame === true && url && companion.startedNavigation?.url === routedUrlKey(url, url)) {
      companion.startedNavigation = null
    }
  }, options)
  handle.addEventListener('destroyed', forget, options)
  sourceHandle.addEventListener('destroyed', forget, options)
}

// Main can reply before the tab manager publishes the new handle. Keep
// subsequent opens serialized, but never infer ownership from an ID alone.
async function publishedCompanion<Handle extends ChatLinkWebContents>(
  deps: OpenChatLinkInTabsDeps<Handle>, sourceId: number, source: Handle,
  tabId: number, url: string, signal: AbortSignal,
): Promise<Handle | null> {
  const subscribe = deps.subscribeTabs
  if (!subscribe || signal.aborted) return null
  let off: (() => void) | undefined
  let cleanup: (() => void) | undefined
  try {
    return await new Promise<Handle | null>(resolve => {
      const cancel = () => resolve(null)
      const check = () => {
        if (deps.getWebContentsById(sourceId) !== source) return cancel()
        const handle = deps.getWebContentsById(tabId)
        if (!handle) return
        if (!deps.splitSlots.some(slot => {
          const leaves = flattenLeaves(slot.root)
          return leaves.some(leaf => leaf.tabId === sourceId) && leaves.some(leaf => leaf.tabId === tabId)
        })) return
        resolve(routedUrlKey(handle.url, '') === routedUrlKey(url, url) ? handle : null)
      }
      signal.addEventListener('abort', cancel, { once: true })
      const timer = setTimeout(cancel, 500)
      cleanup = () => {
        clearTimeout(timer)
        signal.removeEventListener('abort', cancel)
      }
      off = subscribe(check)
      check()
    })
  } finally {
    cleanup?.()
    off?.()
  }
}

async function performChatLinkOpen<Handle extends ChatLinkWebContents>(
  request: {
    sourceTabId: number
    target: ChatLinkNavigationTarget
  },
  deps: OpenChatLinkInTabsDeps<Handle>,
  state: ChatLinkNavigationState,
): Promise<number | null> {
  const { sourceTabId, target } = request
  const sourceHandle = deps.getWebContentsById(sourceTabId)
  if (state.disposed || !sourceHandle || !deps.tabs.some(tab => tab.tabId === sourceTabId)) {
    return null
  }

  const subagent = parseSubagentPageUrl(target.url)
  if (subagent) {
    // Each child is a durable native tab, never the replaceable chat companion.
    // Resolve from live URLs so reload, restored tabs, and user navigation work alike.
    const existing = deps.tabs.find(tab => {
      const route = parseSubagentPageUrl(deps.getWebContentsById(tab.tabId)?.url)
      return route?.conversationId === subagent.conversationId && route.threadId === subagent.threadId
    })
    if (existing) {
      if (existing.tabId === sourceTabId) return existing.tabId
      const sourceSlot = deps.splitSlots.find(slot => flattenLeaves(slot.root).some(leaf => leaf.tabId === sourceTabId))
      const leaf = sourceSlot && flattenLeaves(sourceSlot.root).find(leaf => leaf.tabId === existing.tabId)
      if (leaf) await deps.switchTab(existing.tabId, { focusedCellId: leaf.id })
      else await deps.splitTabWithTab(existing.tabId, 'right', { anchorTabId: sourceTabId })
      return existing.tabId
    }
    return deps.splitTabWithUrl(target.url, 'right', { anchorTabId: sourceTabId })
  }

  const ownedCompanion = state.ownedCompanionBySourceTabId.get(sourceTabId) ?? null
  if (ownedCompanion) {
    const sourceSlot = deps.splitSlots.find((slot) =>
      flattenLeaves(slot.root).some((leaf) => leaf.tabId === sourceTabId)
    ) ?? null
    const companionLeaf = sourceSlot
      ? flattenLeaves(sourceSlot.root).find((leaf) => leaf.tabId === ownedCompanion.tabId) ?? null
      : null
    const companionHandle = companionLeaf
      ? deps.getWebContentsById(companionLeaf.tabId)
      : null
    if (
      companionLeaf && companionHandle === ownedCompanion.handle &&
      routedUrlKey(companionHandle.url, '') === ownedCompanion.lastRoutedUrl
    ) {
      await deps.switchTab(companionLeaf.tabId, { focusedCellId: companionLeaf.id })
      if (state.disposed) return null
      // Focusing the pane can yield to a user navigation. Check ownership again
      // before issuing the load, and register the requested URL before dispatch.
      if (
        state.ownedCompanionBySourceTabId.get(sourceTabId) === ownedCompanion &&
        routedUrlKey(companionHandle.url, '') === ownedCompanion.lastRoutedUrl
      ) {
        ownedCompanion.expectedStarts.push(routedUrlKey(target.url, target.url))
        try {
          await companionHandle.loadURL(target.url)
        } catch (error) {
          forgetCompanion(state, sourceTabId)
          deps.onCompanionNavigationError?.(error)
          return null
        }
        return companionLeaf.tabId
      }
    }
    forgetCompanion(state, sourceTabId)
  }

  const companionTabId = await deps.splitTabWithUrl(target.url, 'right', { anchorTabId: sourceTabId })
  if (companionTabId !== null && !state.disposed) {
    const companionHandle = deps.getWebContentsById(companionTabId) ??
      await publishedCompanion(deps, sourceTabId, sourceHandle, companionTabId, target.url, state.lifetime.signal)
    if (!state.disposed && companionHandle && deps.getWebContentsById(sourceTabId) === sourceHandle &&
        deps.getWebContentsById(companionTabId) === companionHandle) {
      trackCompanion(state, sourceTabId, sourceHandle, companionTabId, companionHandle, target.url)
    }
  }
  return companionTabId
}

export function openChatLinkInTabs<Handle extends ChatLinkWebContents>(
  request: {
    sourceTabId: number
    target: ChatLinkNavigationTarget
  },
  deps: OpenChatLinkInTabsDeps<Handle>,
  state: ChatLinkNavigationState,
): Promise<number | null> {
  // Sequence opens from the same source so a second click observes the split
  // and ownership produced by the first instead of racing another creation.
  const previousOpen = state.pendingOpenBySourceTabId.get(request.sourceTabId) ?? null
  const open = previousOpen
    ? previousOpen.catch(() => null).then(() => performChatLinkOpen(request, deps, state))
    : performChatLinkOpen(request, deps, state)
  state.pendingOpenBySourceTabId.set(request.sourceTabId, open)
  void open.finally(() => {
    if (state.pendingOpenBySourceTabId.get(request.sourceTabId) === open) {
      state.pendingOpenBySourceTabId.delete(request.sourceTabId)
    }
  }).catch(() => {})
  return open
}
