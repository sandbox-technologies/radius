import type { BrowserShellPersistedNavigationHistory } from '@shared/tabs/tab-session'
import type {
  BrowserState,
  BrowserTab,
  BrowserTabMediaCaptureState,
} from './browser-tab-model'
import type { WebContentsHandle, WebContentsObservedState } from './tab-manager'

export type RendererBrowserPresentationUpdater =
  | BrowserState
  | ((previous: BrowserState) => BrowserState)

export interface RendererBrowserPresentationProjectionInput {
  activeTabId: number | null
  displayTabIds: readonly number[]
  handles: readonly WebContentsHandle[]
  overrides?: Partial<Pick<BrowserTab, 'loading' | 'canGoBack' | 'canGoForward'>>
  projectHandle: (
    handle: WebContentsHandle,
    activeTabId: number | null,
    nativeState: WebContentsObservedState | undefined,
  ) => BrowserTab
  projectSnapshotState: (
    state: WebContentsObservedState & { id: number },
    activeTabId: number | null,
  ) => BrowserTab
  statesById: ReadonlyMap<number, WebContentsObservedState>
}

export interface RendererBrowserPresentationProjectionResult {
  handleCount: number
  orderedTabs: BrowserTab[]
  state: BrowserState
}

export interface RendererBrowserPresentationRenderInput {
  activeTabId: number | null
  displayTabIds: readonly number[]
  handles: readonly WebContentsHandle[]
  presentation: BrowserState
  projectHandle: (
    handle: WebContentsHandle,
    activeTabId: number | null,
    nativeState: WebContentsObservedState | undefined,
  ) => BrowserTab
  statesById: ReadonlyMap<number, WebContentsObservedState>
}

export interface RendererBrowserPresentationPort {
  /** Latest accepted compatibility projection, including deferred frame work. */
  getLatest: () => BrowserState
  /** Last projection published to compatibility React consumers. */
  getSnapshot: () => BrowserState
  subscribe: (listener: () => void) => () => void
  /** Advance latest state without scheduling a React render. */
  stage: (updater: RendererBrowserPresentationUpdater) => boolean
  /** Advance latest and published state, notifying subscribers when required. */
  publish: (updater: RendererBrowserPresentationUpdater) => boolean
  /** Publish the already-staged latest state. */
  publishLatest: () => boolean
  /** Derive and publish the compatibility view from authoritative model inputs. */
  reconcile: (
    input: RendererBrowserPresentationProjectionInput,
  ) => RendererBrowserPresentationProjectionResult | null
  /** Replace both snapshots for a new compatibility lifecycle. */
  reset: (state?: BrowserState) => boolean
  release: () => boolean
}

interface RendererBrowserPresentationRecord {
  initial: BrowserState
  latest: BrowserState
  published: BrowserState
  readonly listeners: Set<() => void>
}

function browserTabMediaCaptureEqual(
  left: BrowserTabMediaCaptureState,
  right: BrowserTabMediaCaptureState,
): boolean {
  return left.capturingAudio === right.capturingAudio &&
    left.capturingVideo === right.capturingVideo &&
    left.capturingTab === right.capturingTab &&
    left.capturingWindow === right.capturingWindow &&
    left.capturingDisplay === right.capturingDisplay &&
    left.beingMirrored === right.beingMirrored &&
    left.beingCaptured === right.beingCaptured
}

function stringArraysEqual(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length &&
    left.every((value, index) => value === right[index])
}

export function navigationHistoryEqual(
  left: BrowserShellPersistedNavigationHistory | undefined,
  right: BrowserShellPersistedNavigationHistory | undefined,
): boolean {
  if (left === right) return true
  if (!left || !right) return false
  return left.activeIndex === right.activeIndex &&
    left.entries.length === right.entries.length &&
    left.entries.every((entry, index) => {
      const other = right.entries[index]
      return entry.url === other.url && entry.title === other.title
    })
}

function browserTabsEqual(left: readonly BrowserTab[], right: readonly BrowserTab[]): boolean {
  return left.length === right.length &&
    left.every((tab, index) => {
      const other = right[index]
      return tab.tabId === other.tabId &&
        tab.openerTabId === other.openerTabId &&
        tab.webContentsId === other.webContentsId &&
        tab.rendererWebContentsId === other.rendererWebContentsId &&
        tab.browserTabId === other.browserTabId &&
        tab.browserOpenerTabId === other.browserOpenerTabId &&
        tab.browserWindowId === other.browserWindowId &&
        tab.url === other.url &&
        tab.title === other.title &&
        tab.displayTitle === other.displayTitle &&
        tab.displayTitleSource === other.displayTitleSource &&
        tab.lastMessageAt === other.lastMessageAt &&
        (tab.faviconStatus ?? null) === (other.faviconStatus ?? null) &&
        (tab.hoverPreviewText ?? null) === (other.hoverPreviewText ?? null) &&
        (tab.diffStats?.additions ?? null) === (other.diffStats?.additions ?? null) &&
        (tab.diffStats?.deletions ?? null) === (other.diffStats?.deletions ?? null) &&
        navigationHistoryEqual(tab.navigationHistory, other.navigationHistory) &&
        tab.active === other.active &&
        tab.pinned === other.pinned &&
        tab.highlighted === other.highlighted &&
        tab.groupId === other.groupId &&
        tab.frozen === other.frozen &&
        tab.discarded === other.discarded &&
        tab.needsAttention === other.needsAttention &&
        tab.autoDiscardable === other.autoDiscardable &&
        tab.audible === other.audible &&
        tab.muted === other.muted &&
        browserTabMediaCaptureEqual(tab.mediaCapture, other.mediaCapture) &&
        tab.loading === other.loading &&
        tab.loadProgress === other.loadProgress &&
        tab.canGoBack === other.canGoBack &&
        tab.canGoForward === other.canGoForward &&
        tab.devToolsOpened === other.devToolsOpened &&
        stringArraysEqual(tab.favicons, other.favicons)
    })
}

export function browserStatesEqual(left: BrowserState, right: BrowserState): boolean {
  return left.ready === right.ready &&
    left.loading === right.loading &&
    left.loadProgress === right.loadProgress &&
    left.canGoBack === right.canGoBack &&
    left.canGoForward === right.canGoForward &&
    left.devToolsOpened === right.devToolsOpened &&
    left.currentUrl === right.currentUrl &&
    left.title === right.title &&
    browserTabsEqual(left.tabs, right.tabs)
}

export function browserStateWithProjectedActiveTab(
  previous: BrowserState,
  activeTab: BrowserTab,
): BrowserState {
  let found = false
  const projectedActiveTab = {
    ...activeTab,
    active: true,
    highlighted: true,
  }
  const tabs = previous.tabs.map((tab) => {
    if (tab.tabId === activeTab.tabId) {
      found = true
      return projectedActiveTab
    }
    if (!tab.active && !tab.highlighted) return tab
    return {
      ...tab,
      active: false,
      highlighted: false,
    }
  })
  if (!found) tabs.push(projectedActiveTab)

  const next = {
    ...previous,
    ready: tabs.length > 0,
    loading: activeTab.loading,
    loadProgress: activeTab.loadProgress,
    canGoBack: activeTab.canGoBack,
    canGoForward: activeTab.canGoForward,
    devToolsOpened: activeTab.devToolsOpened,
    currentUrl: activeTab.url || previous.currentUrl,
    title: activeTab.title || previous.title,
    tabs,
  }
  return browserStatesEqual(previous, next) ? previous : next
}

export function browserStateWithProjectedTabs(
  previous: BrowserState,
  tabs: BrowserTab[],
  activeTabId: number | null,
): BrowserState {
  const activeTab = activeTabId === null
    ? null
    : tabs.find((tab) => tab.tabId === activeTabId) ?? null
  const next = {
    ...previous,
    ready: tabs.length > 0,
    loading: activeTab?.loading ?? false,
    loadProgress: activeTab?.loadProgress ?? (tabs.length > 0 ? 1 : 0),
    canGoBack: activeTab?.canGoBack ?? false,
    canGoForward: activeTab?.canGoForward ?? false,
    devToolsOpened: activeTab?.devToolsOpened ?? false,
    currentUrl: activeTab?.url || previous.currentUrl,
    title: activeTab?.title || previous.title,
    tabs,
  }
  return browserStatesEqual(previous, next) ? previous : next
}

export function createInitialBrowserState(initialUrl: string): BrowserState {
  return {
    ready: false,
    loading: false,
    loadProgress: 0,
    canGoBack: false,
    canGoForward: false,
    devToolsOpened: false,
    currentUrl: initialUrl,
    title: 'New Tab',
    tabs: [],
  }
}

export function projectBrowserPresentation(
  previous: BrowserState,
  input: RendererBrowserPresentationProjectionInput,
): RendererBrowserPresentationProjectionResult {
  const handleById = new Map(input.handles.map((handle) => [handle.id, handle]))
  const orderedTabs = input.displayTabIds.flatMap((tabId) => {
    const handle = handleById.get(tabId)
    const nativeState = input.statesById.get(tabId)
    if (handle) return [input.projectHandle(handle, input.activeTabId, nativeState)]
    if (nativeState) {
      return [input.projectSnapshotState(
        { ...nativeState, id: tabId },
        input.activeTabId,
      )]
    }
    return []
  })
  const activeTab = orderedTabs.find((tab) => tab.active) ?? null
  const overrides = input.overrides ?? {}
  const candidate = {
    ...previous,
    ready: orderedTabs.length > 0,
    loading: Boolean(activeTab ? (overrides.loading ?? activeTab.loading) : false),
    loadProgress: activeTab?.loadProgress ?? 1,
    canGoBack: Boolean(activeTab ? (overrides.canGoBack ?? activeTab.canGoBack) : false),
    canGoForward: Boolean(activeTab ? (overrides.canGoForward ?? activeTab.canGoForward) : false),
    devToolsOpened: Boolean(activeTab?.devToolsOpened),
    tabs: orderedTabs,
    currentUrl: activeTab?.url || previous.currentUrl,
    title: activeTab?.title || previous.title,
  }
  return {
    handleCount: input.handles.length,
    orderedTabs,
    state: browserStatesEqual(previous, candidate) ? previous : candidate,
  }
}

/**
 * Final compatibility selector. Structural identity comes from the workspace;
 * cached BrowserState contributes only already-materialized presentation data.
 */
export function projectRenderedBrowserPresentation(
  input: RendererBrowserPresentationRenderInput,
): BrowserState {
  const existingById = new Map(input.presentation.tabs.map((tab) => [tab.tabId, tab]))
  const handlesById = new Map(input.handles.map((handle) => [handle.id, handle]))
  const projectedTabs = input.displayTabIds.flatMap((tabId) => {
    const nativeState = input.statesById.get(tabId)
    const existing = existingById.get(tabId)
    const base = existing ?? (() => {
      const handle = handlesById.get(tabId)
      return handle ? input.projectHandle(handle, input.activeTabId, nativeState) : null
    })()
    if (!base) return []
    return [{
      ...base,
      active: tabId === input.activeTabId,
      highlighted: nativeState?.highlighted === true || tabId === input.activeTabId,
      pinned: nativeState?.pinned ?? base.pinned,
    }]
  })
  return browserStateWithProjectedTabs(
    input.presentation,
    projectedTabs,
    input.activeTabId,
  )
}

/**
 * Owns the legacy renderer-facing BrowserState projection outside React.
 *
 * `latest` is an imperative command cursor and may advance inside an Electron
 * ACK. `published` is the compatibility render snapshot and advances only at
 * an explicit publication boundary. Neither snapshot is browser authority;
 * committed order/lifecycle still comes from Electron and TabWorkspaceModel.
 */
export class RendererBrowserPresentationStore {
  private owner: object | null = null
  private readonly records = new WeakMap<object, RendererBrowserPresentationRecord>()
  private readonly ports = new WeakMap<object, RendererBrowserPresentationPort>()

  claim(owner: object, initial: BrowserState): RendererBrowserPresentationPort {
    if (this.owner !== owner) {
      this.owner = owner
      this.records.set(owner, {
        initial,
        latest: initial,
        published: initial,
        listeners: new Set(),
      })
    } else {
      const record = this.records.get(owner)
      if (record) record.initial = initial
    }
    return this.forOwner(owner, initial)
  }

  activate(owner: object): boolean {
    if (!this.records.has(owner)) return false
    this.owner = owner
    return true
  }

  forOwner(owner: object, fallback?: BrowserState): RendererBrowserPresentationPort {
    const current = this.ports.get(owner)
    if (current) return current
    if (!this.records.has(owner) && fallback) {
      this.records.set(owner, {
        initial: fallback,
        latest: fallback,
        published: fallback,
        listeners: new Set(),
      })
    }
    const record = () => this.records.get(owner)
    const ownsState = () => this.owner === owner
    const update = (
      updater: RendererBrowserPresentationUpdater,
      publication: 'stage' | 'publish',
    ): boolean => {
      const state = record()
      if (!ownsState() || !state) return false
      const candidate = typeof updater === 'function' ? updater(state.latest) : updater
      const next = browserStatesEqual(state.latest, candidate) ? state.latest : candidate
      const latestChanged = next !== state.latest
      state.latest = next
      if (publication === 'stage') return latestChanged
      if (browserStatesEqual(state.published, next)) return latestChanged
      state.published = next
      for (const listener of state.listeners) listener()
      return true
    }
    const read = (selector: (state: RendererBrowserPresentationRecord) => BrowserState) => {
      const state = record()
      if (state) return selector(state)
      if (fallback) return fallback
      throw new Error('browser presentation owner has not been claimed')
    }
    const port: RendererBrowserPresentationPort = {
      getLatest: () => read((state) => state.latest),
      getSnapshot: () => read((state) => state.published),
      subscribe: (listener) => {
        const state = record()
        if (!state) return () => {}
        state.listeners.add(listener)
        return () => state.listeners.delete(listener)
      },
      stage: (updater) => update(updater, 'stage'),
      publish: (updater) => update(updater, 'publish'),
      publishLatest: () => {
        const state = record()
        return state ? update(state.latest, 'publish') : false
      },
      reconcile: (input) => {
        const state = record()
        if (!ownsState() || !state) return null
        const projection = projectBrowserPresentation(state.latest, input)
        update(projection.state, 'publish')
        return projection
      },
      reset: (initial) => {
        const state = record()
        if (!ownsState() || !state) return false
        if (initial) state.initial = initial
        const next = initial ?? state.initial
        const changed = !browserStatesEqual(state.latest, next) ||
          !browserStatesEqual(state.published, next)
        state.latest = next
        if (browserStatesEqual(state.published, next)) {
          state.published = next
          return changed
        }
        state.published = next
        for (const listener of state.listeners) listener()
        return true
      },
      release: () => this.release(owner),
    }
    this.ports.set(owner, port)
    return port
  }

  release(owner: object): boolean {
    if (this.owner !== owner) return false
    this.owner = null
    return true
  }
}

export const rendererBrowserPresentationStore = new RendererBrowserPresentationStore()
