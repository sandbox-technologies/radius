import type {
  BrowserTabContext,
} from '@inspector/contracts'
import {
  type ChatPageCommand,
  type ChatPageConversationSnapshot,
  type ChatPageGitSnapshot,
  type ChatPageProjectSnapshot,
  type ChatPageSeedSnapshot,
  type ChatPageSnapshot,
} from '@shared/internal-pages/contracts/chat'
import { computeChatSnapshotSignature, sameChatSnapshot, type ChatSnapshotSignature } from '@shared/internal-pages/chat-snapshot-signature'
import type { CommandOutcome } from '@shared/internal-pages/chat-command-handling'
import { isChatPageUrl, parseChatPageUrl } from '@shared/chat/chat-url'
import {
  type ChatLinkNavigationTarget,
} from '@shared/chat/link-navigation'
import { buildRadiusCoreProjectGitDiffPageUrl } from '@shared/internal-pages/urls'
import type {
  BrowserShellBrowserViewContext,
  BrowserShellPermissionMode,
} from '@shared/chat/contracts'
import {
  type RuntimeIntelligenceLevel,
} from '@shared/agent-runtime/model-controls'
import {
  capabilitiesForRuntimeProvider,
} from '@renderer/features/chat/runtime/browser-shell-runtime-provider-data'
import type {
  BrowserShellHostBrowserTab,
  useBrowserShellChatHost,
} from '@renderer/features/chat/host/browser-shell-chat-host'
import type { ActiveConversationIdentity } from '@renderer/features/chat/context/chat-conversations-state'
import { setBrowserShellChatContext } from '@renderer/features/chat/host/browser-shell-chat-context-registry'
import { rendererChatConversationService } from '@renderer/features/chat/host/renderer-chat-conversation-service'

import { debugChatSend as logChatSendDebug, warnChatSend as warnChatSendDebug } from '@renderer/features/chat/debug/chat-send-debug-log'
import { DEFAULT_CHAT_CHROME_TITLE, getBrowserTabChromeTitle } from '@renderer/features/tabs/lib/browser-tab-title'
import {
  postProfileStateToInternalPage,
  type InternalPageProfileStatePayload,
  type ProfileStateWebContents,
} from '@renderer/features/profiles/renderer-internal-page-profile-service'
import {
  CONTENT_VIEW_INTERNAL_PAGE_CHANNEL,
  toInternalPageMessageEnvelope,
} from '@renderer/features/tabs/internal-pages/internal-page-message-envelope'
import { setRadiusCoreSurfaceChatConversationScope } from '@renderer/features/radius-core-surfaces/host-api-bridge'
import {
  getCachedProjectGitSurfaceStatus,
  subscribeProjectGitSurfaceStatus,
} from '@renderer/features/tabs/internal-pages/project-git-surface-state'
import {
  subscribeProjectGitLiveStatus,
} from '@renderer/features/project-git/state/project-git-live-status'
import { debugProjectGitBranchSync } from '@renderer/features/project-git/debug/project-git-branch-sync-debug'
import { setProjectGitDiffTabStatsFromFiles } from '@renderer/features/tabs/state/project-git-diff-tab-stats-store'
import { browserShellTabExtrasStore } from '@renderer/features/tabs/state/tab-extras-store'
import { rendererChatRuntimeService } from '@renderer/features/chat/host/renderer-chat-runtime-service'
import { postReviewDiffTurnFilesToSplit } from '@renderer/features/tabs/internal-pages/post-review-diff-turn-files'
import { postAppearanceToInternalPage } from '@renderer/shared/appearance/internal-page-appearance-registry'
import { dispatchNewtabReady } from '@renderer/features/tabs/internal-pages/newtab-events'
import {
  settingsPreferencesRuntimeSignature,
  settingsPreferencesStore,
} from '@renderer/features/settings/state/settings-preferences-store'
import type { BrowserTab } from '../runtime/browser-tab-model'
import { rendererTabProductService } from '../runtime/renderer-tab-product-service'
import type { WebContentsHandle } from '../runtime/tab-manager'
import type { AppearanceSnapshot } from '@shared/appearance/contracts'
import { summarizeChatPageCommand, toChatPageCommand } from './chat-page-command'

export type InternalPageThemeWebContents = WebContentsHandle & {
  internalPages?: {
    postMessage?: (channel: string, payload?: unknown) => void
    send?: (channel: string, payload?: unknown) => void
  }
  sendToInternalPage?: (channel: string, payload?: unknown) => void
}

type InternalPageRawIpcWebContents = WebContentsHandle & {
  addEventListener?: (type: string, listener: EventListener) => void
  removeEventListener?: (type: string, listener: EventListener) => void
}

/** WebContents handle augmented with the internal-page bridge surface. */
export type ChatBridgeWebContents = WebContentsHandle & {
  internalPages?: {
    onMessage?: (channel: string, handler: (payload: unknown) => void) => () => void
    postMessage?: (channel: string, payload?: unknown) => void
    send?: (channel: string, payload?: unknown) => void
    getInfo?: () => unknown
    refreshInfo?: () => Promise<unknown>
    whenReady?: () => Promise<unknown>
  }
  sendToInternalPage?: (channel: string, payload?: unknown) => void
}

const chatSnapshotRefreshByWebContentsId = new Map<number, () => void>()

export function refreshInstalledChatBridgeSnapshot(webContentsId: number | null | undefined): void {
  if (webContentsId == null) return
  chatSnapshotRefreshByWebContentsId.get(webContentsId)?.()
}

export function postAppearanceStateToInternalPage(
  wc: (InternalPageThemeWebContents & ProfileStateWebContents) | null,
  appearanceSnapshot: AppearanceSnapshot,
  profilePayload: InternalPageProfileStatePayload,
): void {
  postAppearanceToInternalPage(wc, appearanceSnapshot)
  postProfileStateToInternalPage(wc, profilePayload)
}

type ChatHost = ReturnType<typeof useBrowserShellChatHost>
type SelectedConversation = ReturnType<ChatHost['selectConversationForTab']>
type MaybeChatContext = ReturnType<ChatHost['resolveChatContext']>
type ResolvedChatContext = NonNullable<MaybeChatContext>
type ActiveChatIdentity = NonNullable<ChatHost['activeConversation']>

function buildProjectSnapshot(
  context?: {
    identity: {
      projectPath?: string | null
      projectLabel?: string | null
      workspaceKind?: ChatPageProjectSnapshot['workspaceKind']
      workspaceId?: string | null
      sourceProjectPath?: string | null
    }
  } | null,
  extras?: {
    projectPath?: string | null
    projectLabel?: string | null
    workspaceKind?: ChatPageProjectSnapshot['workspaceKind']
    workspaceId?: string | null
    sourceProjectPath?: string | null
    worktreeStatus?: ChatPageProjectSnapshot['worktreeStatus']
    worktreeError?: string | null
    worktreeRetrying?: boolean
  },
): ChatPageProjectSnapshot {
  const identity = context?.identity
  return {
    projectPath: identity?.projectPath ?? extras?.projectPath ?? null,
    projectLabel: identity?.projectLabel ?? extras?.projectLabel ?? null,
    workspaceKind: identity?.workspaceKind ?? extras?.workspaceKind ?? null,
    workspaceId: identity?.workspaceId ?? extras?.workspaceId ?? null,
    sourceProjectPath: identity?.sourceProjectPath ?? extras?.sourceProjectPath ?? null,
    worktreeStatus: extras?.worktreeStatus ?? null,
    worktreeError: extras?.worktreeError ?? null,
    worktreeRetrying: extras?.worktreeRetrying ?? false,
  }
}

function resolveReadyChatIdForActiveTab(
  activeTab: Pick<BrowserTab, 'tabId' | 'url'>,
  getBrowserTabExtras: (browserTabId: number) => { activeConversationId?: string | null } | undefined,
): string | null {
  const urlChatId = parseChatPageUrl(activeTab.url)
  if (urlChatId) return urlChatId
  if (!isChatPageUrl(activeTab.url)) return null
  const restoredChatId = getBrowserTabExtras(activeTab.tabId)?.activeConversationId?.trim()
  return restoredChatId || null
}

function browserTabContextFromHostTab(tab: BrowserShellHostBrowserTab): BrowserTabContext {
  return {
    tabId: String(tab.tabId),
    ...(tab.browserTabId !== undefined ? { browserTabId: String(tab.browserTabId) } : {}),
    title: tab.title || 'Untitled',
    url: tab.url || '',
    ...(tab.favicon ? { favicon: tab.favicon } : {}),
  }
}

function buildStartComposerContext(
  activeTab: Pick<BrowserTab, 'tabId' | 'url'>,
  browserTabs: readonly BrowserShellHostBrowserTab[],
  profileId: string | null,
): NonNullable<MaybeChatContext> {
  const runtime = rendererChatRuntimeService.getRuntimeSelectionForTab(activeTab.tabId)
  const openBrowserTabs = browserTabs.map(browserTabContextFromHostTab)
  const currentBrowserTab = openBrowserTabs.find((tab) => tab.tabId === String(activeTab.tabId))

  return {
    identity: {
      browserTabId: activeTab.tabId,
      conversationId: '',
      sessionId: `start:${activeTab.tabId}`,
      scopeId: `start:${profileId ?? 'default-profile'}:${activeTab.tabId}`,
      profileId: profileId ?? undefined,
      persistenceRootPath: `browser-shell:start:${profileId ?? 'default-profile'}:${activeTab.tabId}`,
    },
    runtime,
    currentBrowserTab,
    visibleBrowserTabs: currentBrowserTab ? [currentBrowserTab] : undefined,
    openBrowserTabs,
    browserUrl: currentBrowserTab?.url || activeTab.url || undefined,
    capabilities: capabilitiesForRuntimeProvider(runtime.provider),
  }
}

function emptyGitSnapshot(projectPath: string | null): ChatPageGitSnapshot {
  return {
    projectPath,
    currentBranch: null,
    defaultBranch: null,
    dirtyFileCount: 0,
    branches: [],
    status: projectPath ? 'loading' : 'idle',
  }
}

function buildGitSnapshot(projectPath: string | null): ChatPageGitSnapshot {
  if (!projectPath) return emptyGitSnapshot(null)
  const cached = getCachedProjectGitSurfaceStatus(projectPath)
  if (!cached) return emptyGitSnapshot(projectPath)
  const { response, updatedAt } = cached
  if (!response.success) {
    return {
      projectPath,
      currentBranch: null,
      defaultBranch: null,
      dirtyFileCount: 0,
      branches: [],
      status: 'error',
      error: response.error,
      updatedAt,
    }
  }
  return {
    projectPath,
    currentBranch: response.currentBranch,
    defaultBranch: response.defaultBranch,
    dirtyFileCount: response.dirtyFileCount,
    branches: response.branches,
    status: 'ready',
    updatedAt,
  }
}

function toConversationSnapshot(identity: ActiveChatIdentity): ChatPageConversationSnapshot {
  const { conversation } = identity
  return {
    id: conversation.id,
    scopeId: identity.scopeId,
    browserTabId: identity.browserTabId,
    label: conversation.label,
    createdAt: conversation.createdAt,
    lastUsedAt: conversation.lastUsedAt,
    ...(conversation.lastMessageAt ? { lastMessageAt: conversation.lastMessageAt } : {}),
    ...(conversation.projectId ? { projectId: conversation.projectId } : {}),
    ...(conversation.workspace
      ? {
          workspace: {
            kind: conversation.workspace.kind,
            ...(conversation.workspace.cwdPath ? { cwdPath: conversation.workspace.cwdPath } : {}),
            ...(conversation.workspace.kind === 'project' ? { projectId: conversation.workspace.projectId } : {}),
            ...(conversation.workspace.kind === 'scratch' ? { scratchId: conversation.workspace.scratchId } : {}),
          },
        }
      : {}),
  }
}

/**
 * Dependencies the connection bridge reads at event time. The hook parks these
 * in a `useLatestRef` and passes a getter, so the install closure (created once
 * per webContents) always sees fresh values without re-subscribing.
 */
export interface ChatCommandBridgeDeps {
  openChatInCurrentTab: (
    options?: { browserTabId?: number; navigationMode?: 'push' | 'replace'; transitionInPlace?: boolean }
  ) => Promise<number | null>
  openChatSplit: (options?: { chatId?: string }) => Promise<number | null>
  activeBrowserViewContext: BrowserShellBrowserViewContext | null
  openChatLink: (request: {
    sourceTabId: number
    target: ChatLinkNavigationTarget
  }) => Promise<number | null>
  getWebContentsById: (tabId: number | null | undefined) => WebContentsHandle | null
  focusContentViewGuestForTab: (tabId: number) => boolean
  selectConversationForTab: ChatHost['selectConversationForTab']
  resolveChatContext: ChatHost['resolveChatContext']
  getBrowserTabExtras: ChatHost['getBrowserTabExtras']
  setConversationHoverPreviewText: ChatHost['setConversationHoverPreviewText']
  updateConversationInputState: ChatHost['updateConversationInputState']
  setPopoverPreviewTabId: (tabId: number | null) => void
  setDefaultChatEffort: (effort: RuntimeIntelligenceLevel) => Promise<unknown>
  setDefaultChatPermissions: (permissionMode: BrowserShellPermissionMode) => Promise<unknown>
  pendingSeedByBrowserTabId: ChatHost['pendingSeedByBrowserTabId']
  pendingSeedHtmlContentByBrowserTabId: ChatHost['pendingSeedHtmlContentByBrowserTabId']
  pendingSeedImageAttachmentsByBrowserTabId: ChatHost['pendingSeedImageAttachmentsByBrowserTabId']
  pendingSeedMentionContextsByBrowserTabId: ChatHost['pendingSeedMentionContextsByBrowserTabId']
  appearanceSnapshot: AppearanceSnapshot
  profilePayload: InternalPageProfileStatePayload
  currentProfileId: string | null
  browserTabs: readonly BrowserShellHostBrowserTab[]
}

export interface ChatCommandBridgeSurfaceBinding {
  surfaceId: string
  surfaceKind: 'chat-page'
  conversationId: string | null
  browserTabId: number
  browserViewContext?: BrowserShellBrowserViewContext | null
}

export interface ChatCommandBridgeOptions {
  getSurfaceBinding?: () => ChatCommandBridgeSurfaceBinding | null
}

/**
 * Browser chrome and draft synchronization live for the owning webContents.
 * Read its current tab through getTab even while a different tab is active.
 * Conversation writes use the scoped agent API independently of this bridge.
 */
// Pages that never post `ready` (none today) still receive a snapshot from a
// host readiness signal after this grace period; every current chat document
// posts its first `ready` from the boot script within ~100 ms of document start.
const HOST_READY_SNAPSHOT_FALLBACK_MS = 1500

export function installChatCommandBridge(
  wc: ChatBridgeWebContents,
  getTab: () => BrowserTab | null,
  getDeps: () => ChatCommandBridgeDeps,
  options: ChatCommandBridgeOptions = {},
): () => void {
  let disposed = false
  let unsubscribeProjectGitLiveStatus: (() => void) | null = null
  let liveProjectGitPath: string | null = null
  let selectedSession: { identity: ActiveConversationIdentity; context: ResolvedChatContext } | null = null
  let historyBindingGeneration = 0
  const pendingConversationLookups = new Map<string, Promise<void>>()
  const completedConversationLookups = new Set<string>()
  // The page confirms it can receive messages by posting its first `ready`
  // for the current document. Host readiness signals fire before that
  // listener exists, and the boot script retries `ready` until a snapshot
  // lands, so only the first page-confirmed ready per document may replay
  // the document-scoped effects and force a resend of an identical snapshot.
  let pageReadyForDocument = false
  let hostReadySnapshotFallbackTimer: ReturnType<typeof setTimeout> | null = null
  const clearHostReadySnapshotFallback = () => {
    if (hostReadySnapshotFallbackTimer === null) return
    clearTimeout(hostReadySnapshotFallbackTimer)
    hostReadySnapshotFallbackTimer = null
  }
  let deliveredSignature: ChatSnapshotSignature | undefined
  const resetDocumentReadyState = () => {
    deliveredSignature = undefined
    pageReadyForDocument = false
    completedConversationLookups.clear()
    clearHostReadySnapshotFallback()
  }
  let pendingChatActionFocusRequestId = 0
  const pendingChatActionFocusTimerIds = new Set<number>()
  const bindProjectGitLiveStatus = (projectPath: string | null) => {
    const normalizedProjectPath = projectPath?.trim() || null
    if (liveProjectGitPath === normalizedProjectPath) return
    unsubscribeProjectGitLiveStatus?.()
    unsubscribeProjectGitLiveStatus = null
    liveProjectGitPath = normalizedProjectPath
    if (!normalizedProjectPath) return
    unsubscribeProjectGitLiveStatus = subscribeProjectGitLiveStatus(
      normalizedProjectPath,
      () => {},
    )
  }

  const getSurfaceBinding = (): ChatCommandBridgeSurfaceBinding | null => (
    options.getSurfaceBinding?.() ?? null
  )

  const selectConversationForSurface = (
    activeTab: BrowserTab,
    conversationId: string,
  ): SelectedConversation => {
    const request = { ...getRequest(activeTab), conversationId }
    return getDeps().selectConversationForTab(request)
  }

  const sendChatSnapshot = (
    chatId: string | null,
    exists: boolean,
    label?: string,
    selected?: SelectedConversation,
    context?: MaybeChatContext,
    seed?: ChatPageSeedSnapshot,
  ) => {
    // An unavailable route must not retain a former transcript capability,
    // trigger a queued seed, or keep its workspace/session producers alive.
    if (!exists) { label = undefined; selected = undefined; context = undefined; seed = undefined }
    const { getBrowserTabExtras, setConversationHoverPreviewText } = getDeps()
    const activeTab = getTab()
    const extras = exists ? getBrowserTabExtras(selected?.browserTabId ?? activeTab?.tabId ?? -1) : undefined
    const project = buildProjectSnapshot(context, extras)
    bindProjectGitLiveStatus(project.projectPath)
    const git = buildGitSnapshot(project.projectPath)
    debugProjectGitBranchSync('chat-host:snapshot-built', {
      browserTabId: selected?.browserTabId ?? activeTab?.tabId ?? null,
      chatId,
      projectPath: project.projectPath,
      currentBranch: git.currentBranch,
      gitStatus: git.status,
    })
    if (exists && chatId) {
      // Chat tab detail cards show stable workspace context. Tool activity is
      // already visible in the conversation, while the checked-out branch is
      // the useful at-a-glance identity when sweeping across chat tabs.
      setConversationHoverPreviewText(chatId, git.currentBranch)
    }
    const surfaceBinding = getSurfaceBinding()
    const snapshotTabId = selected?.browserTabId ?? activeTab?.tabId
    // A draft seeded from a remembered pick reports it, so its page never
    // falls back to a shared default that a later pick elsewhere could move.
    const snapshotRuntime = context?.runtime
      ?? (extras?.startChatRuntime ? rendererChatRuntimeService.resolveDraftRuntime(extras.startChatRuntime, extras.startChatRuntimePinned) : undefined)
      ?? (!chatId && typeof snapshotTabId === 'number'
        ? rendererChatRuntimeService.getDraftSeededRuntimeForTab(snapshotTabId) ?? undefined
        : undefined)
    const basePayload: ChatPageSnapshot = {
      route: {
        chatId,
        exists,
        label,
      },
      ...(surfaceBinding
        ? {
            presentation: {
              surfaceId: surfaceBinding.surfaceId,
              surfaceKind: surfaceBinding.surfaceKind,
              browserTabId: surfaceBinding.browserTabId,
              ...(surfaceBinding.browserViewContext?.id
                ? { browserViewId: surfaceBinding.browserViewContext.id }
                : {}),
            },
          }
        : {}),
      ...(selected ? { conversation: toConversationSnapshot(selected) } : {}),
      ...(context ? { context } : {}),
      ...(snapshotRuntime ? { runtime: snapshotRuntime } : {}),
      ...(selected || seed?.prompt
        ? {
            composer: {
              draft: selected?.conversation.inputState?.inputValue ?? '',
              ...(seed?.prompt ? { pendingSeed: seed } : {}),
            },
          }
        : {}),
      surface: {
        project,
        git,
      },
    }
    const snapshotSignature = computeChatSnapshotSignature(basePayload)
    if (chatId && sameChatSnapshot(deliveredSignature, snapshotSignature)) {
      debugProjectGitBranchSync('chat-host:snapshot-skipped-unchanged', {
        browserTabId: activeTab?.tabId ?? null,
        chatId,
        projectPath: project.projectPath,
        currentBranch: git.currentBranch,
      })
      logChatSendDebug('chat-bridge:snapshot-skip-unchanged', {
        browserTabId: activeTab?.tabId ?? -1,
        webContentsId: wc.id,
        chatId,
      })
      return
    }
    logChatSendDebug('chat-bridge:send-snapshot', {
      browserTabId: activeTab?.tabId ?? -1,
      webContentsId: wc.id,
      chatId,
      exists,
      hasSeed: Boolean(seed?.prompt),
      projectPath: project.projectPath,
      currentBranch: git.currentBranch,
      gitStatus: git.status,
      runtimeProvider: context?.runtime.provider ?? null,
      runtimeModel: context?.runtime.model ?? null,
      runtimeRevision: context?.runtime.revision ?? null,
      runtimeChatMode: context?.runtime.chatMode ?? 'agent',
    })
    setRadiusCoreSurfaceChatConversationScope(wc, exists ? chatId : null)
    wc.internalPages?.postMessage?.('chat:snapshot', basePayload)
    deliveredSignature = chatId ? snapshotSignature : undefined
    debugProjectGitBranchSync('chat-host:snapshot-sent', {
      browserTabId: activeTab?.tabId ?? null,
      chatId,
      projectPath: project.projectPath,
      currentBranch: git.currentBranch,
    })
  }

  const bindLiveSession = (selected: ActiveConversationIdentity, context: ResolvedChatContext) => {
    if (selectedSession?.identity.conversation.id !== selected.conversation.id) historyBindingGeneration++
    selectedSession = { identity: selected, context }
    setBrowserShellChatContext(context.identity.scopeId, context.identity.sessionId, context)
  }

  const getRequest = (activeTab: BrowserTab) => ({
    browserTabId: activeTab.tabId,
    profileId: getDeps().currentProfileId,
    label: getBrowserTabChromeTitle(activeTab, 'New Chat'),
  })
  const getPendingSeedForBrowserTab = (browserTabId: number): ChatPageSeedSnapshot | undefined => {
    const {
      pendingSeedByBrowserTabId,
      pendingSeedMentionContextsByBrowserTabId,
      pendingSeedHtmlContentByBrowserTabId,
      pendingSeedImageAttachmentsByBrowserTabId,
    } = getDeps()
    const prompt = pendingSeedByBrowserTabId[browserTabId]?.trim()
    if (!prompt) return undefined
    const mentionContexts = pendingSeedMentionContextsByBrowserTabId[browserTabId] ?? []
    const htmlContent = pendingSeedHtmlContentByBrowserTabId[browserTabId]?.trim()
    const imageAttachments = pendingSeedImageAttachmentsByBrowserTabId[browserTabId] ?? []
    return {
      prompt,
      ...(mentionContexts.length ? { mentionContexts } : {}),
      ...(htmlContent ? { htmlContent } : {}),
      ...(imageAttachments.length ? { imageAttachments } : {}),
    }
  }
  const resolveSelectedChatContext = (selected: ActiveConversationIdentity | null | undefined) =>
    getDeps().resolveChatContext(selected, { browserTabs: getDeps().browserTabs })

  const handleReady = (
    chatId: string | null,
    source: 'page' | 'host' | 'host-fallback' = 'host',
  ) => {
    const activeTab = getTab()
    if (disposed || !activeTab) return
    const firstPageReady = source === 'page' && !pageReadyForDocument
    if (source === 'page') {
      pageReadyForDocument = true
      clearHostReadySnapshotFallback()
    }
    // Host readiness can fire before the page's message listener exists; a
    // snapshot posted then is dropped and the page must retry `ready` anyway.
    // Prepare the session now, but leave the transcript send to the page's
    // confirmed ready (or a bounded fallback for pages that never post one).
    const deferSnapshot = source === 'host' && !pageReadyForDocument
    // Document-scoped replays run once per confirmed document: later `ready`
    // retries only re-send a snapshot whose rendered content changed.
    const replayDocumentState = firstPageReady || source === 'host-fallback'
    if (replayDocumentState) {
      // Replay the latest composer catalog when an internal chat page reloads.
      dispatchNewtabReady({ browserTabId: activeTab.tabId })
    }
    const { getBrowserTabExtras, appearanceSnapshot, profilePayload } = getDeps()
    const effectiveChatId = getSurfaceBinding()?.conversationId
      ?? chatId
      ?? resolveReadyChatIdForActiveTab(activeTab, getBrowserTabExtras)
    // A fresh document asks for current state — deliver it even if the content
    // matches a snapshot sent to a prior page instance. Clear the dedup entry
    // once per document so the snapshot below is not suppressed as "unchanged"
    // (otherwise a reloaded page would render empty). Boot-script retries and
    // React's own ready for the same document keep the entry: the byte-identical
    // multi-hundred-KB transcript would otherwise be serialized into the page
    // once per retry while the page is still parsing its first copy.
    if (replayDocumentState) deliveredSignature = undefined
    logChatSendDebug('chat-bridge:ready', {
      browserTabId: activeTab.tabId,
      webContentsId: wc.id,
      chatId,
      effectiveChatId,
      activeTabUrl: activeTab.url,
      source,
      deferSnapshot,
    })
    if (replayDocumentState) {
      postAppearanceStateToInternalPage(
        wc as (InternalPageThemeWebContents & ProfileStateWebContents) | null,
        appearanceSnapshot,
        profilePayload,
      )
    }
    if (deferSnapshot) {
      clearHostReadySnapshotFallback()
      hostReadySnapshotFallbackTimer = setTimeout(() => {
        hostReadySnapshotFallbackTimer = null
        if (disposed || pageReadyForDocument) return
        handleReady(chatId, 'host-fallback')
      }, HOST_READY_SNAPSHOT_FALLBACK_MS)
    }
    if (!effectiveChatId) {
      if (deferSnapshot) return
      const startContext = buildStartComposerContext(
        activeTab,
        getDeps().browserTabs,
        getDeps().currentProfileId,
      )
      sendChatSnapshot(null, true, DEFAULT_CHAT_CHROME_TITLE, undefined, startContext)
      return
    }
    const selected = selectConversationForSurface(activeTab, effectiveChatId)
    const lookupGeneration = historyBindingGeneration
    const request = { ...getRequest(activeTab), conversationId: effectiveChatId }
    const lookupKey = JSON.stringify([lookupGeneration, request.profileId, activeTab.tabId, effectiveChatId])
    const needsRecovery = !selected || rendererChatConversationService.shouldRestoreRuntime(effectiveChatId)
    if (needsRecovery && !completedConversationLookups.has(lookupKey)) {
      if (!pendingConversationLookups.has(lookupKey)) {
        const isCurrent = () => {
          const currentTab = getTab()
          return !disposed && historyBindingGeneration === lookupGeneration
            && currentTab?.tabId === activeTab.tabId
            && (getSurfaceBinding()?.conversationId
              ?? resolveReadyChatIdForActiveTab(currentTab, getDeps().getBrowserTabExtras)) === effectiveChatId
            && getRequest(currentTab).profileId === request.profileId
        }
        const pending = rendererChatConversationService.recoverConversationForTab(request, isCurrent)
          .then(() => {
            if (!isCurrent()) return
            completedConversationLookups.add(lookupKey)
            handleReady(effectiveChatId, source)
          })
          .catch(error => {
            warnChatSendDebug('chat-bridge:conversation-recovery-failed', {
              chatId: effectiveChatId, message: error instanceof Error ? error.message : String(error),
            })
            if (selected && isCurrent()) {
              completedConversationLookups.add(lookupKey)
              handleReady(effectiveChatId, source)
            }
          })
          .finally(() => pendingConversationLookups.delete(lookupKey))
        pendingConversationLookups.set(lookupKey, pending)
      }
      return
    }
    const context = resolveSelectedChatContext(selected)
    const seed = getPendingSeedForBrowserTab(activeTab.tabId)
    logChatSendDebug('chat-bridge:ready-chat-selected', {
      browserTabId: activeTab.tabId,
      chatId: effectiveChatId,
      hasSelected: Boolean(selected),
      hasContext: Boolean(context),
      hasSeed: Boolean(seed?.prompt),
    })
    if (selected && context) {
      bindLiveSession(selected, context)
    }
    if (deferSnapshot) return
    sendChatSnapshot(effectiveChatId, Boolean(selected), selected?.conversation.label, selected, context, seed)
  }

  const currentSession = (id: string) => selectedSession?.identity.conversation.id === id ? selectedSession : null

  const commandHandlers: {
    [K in ChatPageCommand['type']]: (command: Extract<ChatPageCommand, { type: K }>) => CommandOutcome
  } = {
    ready: (command) => {
      handleReady(command.chatId, 'page')
      return { handled: true }
    },
    'set-draft': (command) => {
      const session = currentSession(command.chatId)
      if (!session) return { handled: false, reason: 'set-draft: no session for chat' }
      getDeps().updateConversationInputState(session.identity.scopeId, session.identity.conversation.id, {
        inputValue: command.value,
      })
      return { handled: true }
    },
    'rename-conversation': (command) => {
      const session = currentSession(command.chatId)
      if (!session) return { handled: false, reason: 'rename-conversation: no session for chat' }
      const updated = rendererChatConversationService.updateConversationLabel(
        null,
        session.identity.conversation.id,
        command.title,
        { source: 'user', replacePolicy: 'always' },
      )
      // The tab can move to another conversation before this command lands.
      // Leave it alone then: retitling or re-selecting would hit the wrong chat.
      const activeTab = getTab()
      if (!activeTab || resolveReadyChatIdForActiveTab(activeTab, getDeps().getBrowserTabExtras) !== session.identity.conversation.id) {
        return { handled: true }
      }
      void rendererTabProductService.setTabTitleOverride(activeTab.tabId, command.title)
      if (updated) handleReady(session.identity.conversation.id, 'page')
      return { handled: true }
    },
    'select-start-runtime': (command) => {
      const tab = getTab()
      if (!tab || parseChatPageUrl(tab.url)) return { handled: false, reason: 'start runtime requires a draft tab' }
      rendererChatRuntimeService.setStartRuntimeSelection(tab.tabId, command.runtime)
      if (command.userPick) rendererChatRuntimeService.recordRuntimePick({ browserTabId: tab.tabId }, command.runtime)
      sendChatSnapshot(null, true, DEFAULT_CHAT_CHROME_TITLE)
      return { handled: true }
    },
    'focus-chat-action': (command) => {
      const bridgeTabId = getTab()?.tabId ?? null
      if (bridgeTabId !== command.browserTabId) {
        return { handled: false, reason: 'focus-chat-action: bridge tab mismatch' }
      }

      pendingChatActionFocusRequestId += 1
      const requestId = pendingChatActionFocusRequestId
      for (const timerId of pendingChatActionFocusTimerIds) window.clearTimeout(timerId)
      pendingChatActionFocusTimerIds.clear()
      const attempt = (): boolean => {
        if (disposed || requestId !== pendingChatActionFocusRequestId) return true
        const focused = getDeps().focusContentViewGuestForTab(command.browserTabId)
        if (focused) {
          pendingChatActionFocusRequestId += 1
          for (const timerId of pendingChatActionFocusTimerIds) window.clearTimeout(timerId)
          pendingChatActionFocusTimerIds.clear()
        }
        return focused
      }
      if (!attempt()) {
        for (const delayMs of [50, 150]) {
          const timerId = window.setTimeout(() => {
            pendingChatActionFocusTimerIds.delete(timerId)
            attempt()
          }, delayMs)
          pendingChatActionFocusTimerIds.add(timerId)
        }
      }
      return { handled: true }
    },
    'preview-tab': (command) => {
      getDeps().setPopoverPreviewTabId(command.tabId)
      return { handled: true }
    },
    'open-link': (command) => {
      const sourceTabId = getTab()?.tabId ?? null
      if (sourceTabId === null) return { handled: false, reason: 'open-link: no source tab' }
      void getDeps().openChatLink({ sourceTabId, target: command.target }).catch((error) => {
        warnChatSendDebug('chat-bridge:open-link-error', {
          sourceTabId,
          targetKind: command.target.kind,
          url: command.target.url,
          message: error instanceof Error ? error.message : String(error),
        })
      })
      return { handled: true }
    },
    'open-review-diff': (command) => {
      const session = currentSession(command.chatId)
      if (!session) return { handled: false, reason: 'open-review-diff: no session for chat' }
      const projectPath = command.projectPath?.trim() ||
        session.context.identity.projectPath?.trim() ||
        session.context.identity.cwdPath?.trim() ||
        null
      if (!projectPath) return { handled: false, reason: 'open-review-diff: no project path' }
      const browserTabId = session.identity.browserTabId
      const turnId = command.turnId?.trim() || null
      const initialFilePath = command.initialFilePath?.trim() || null
      const conversationId = session.identity.conversation.id
      const projectLabel = command.projectLabel ?? session.context.identity.projectLabel ?? null
      const diffUrl = buildRadiusCoreProjectGitDiffPageUrl({
        projectPath,
        projectLabel,
        conversationId,
        turnId,
        turnIndex: command.turnIndex,
        initialFilePath,
        turnFiles: command.files,
      })
      logChatSendDebug('chat-bridge:review-diff-open', {
        chatId: command.chatId,
        browserTabId,
        projectPath,
        projectLabel,
        conversationId,
        turnId,
        initialFilePath,
        diffUrl,
        fileCount: command.files.length,
        filePaths: command.files.map((file) => file.path).slice(0, 25),
      })
      const sourceTabId = getTab()?.tabId ?? browserTabId
      void getDeps().openChatLink({
        sourceTabId,
        target: { kind: 'internal-split', url: diffUrl },
      }).then((tabId) => {
        logChatSendDebug('chat-bridge:review-diff-split-result', {
          chatId: command.chatId,
          browserTabId,
          tabId,
          projectPath,
          conversationId,
          turnId,
          fileCount: command.files.length,
        })
        if (tabId === null || command.files.length === 0) return
        setProjectGitDiffTabStatsFromFiles(tabId, command.files)
        return postReviewDiffTurnFilesToSplit(tabId, {
          projectPath,
          conversationId,
          turnId,
          files: command.files,
        }, (id) => getDeps().getWebContentsById(id), () => disposed)
      }).catch((error) => {
        warnChatSendDebug('chat-bridge:review-diff-split-error', {
          chatId: command.chatId,
          browserTabId,
          projectPath,
          conversationId,
          turnId,
          message: error instanceof Error ? error.message : String(error),
        })
      })
      return { handled: true }
    },
    'open-settings': (command) => {
      void window.browserShell.openSettings({ section: command.section ?? 'chat' })
      return { handled: true }
    },
    'set-default-chat-model': (command) => {
      void window.browserShell.setDefaultChatModel(command.model).catch((error) => {
        warnChatSendDebug('chat-bridge:set-default-chat-model-failed', {
          model: command.model,
          message: error instanceof Error ? error.message : String(error),
        })
      })
      return { handled: true }
    },
    'set-default-chat-effort': (command) => {
      void getDeps().setDefaultChatEffort(command.effort).catch((error) => {
        warnChatSendDebug('chat-bridge:set-default-chat-effort-failed', {
          effort: command.effort,
          message: error instanceof Error ? error.message : String(error),
        })
      })
      return { handled: true }
    },
    'set-default-chat-permissions': (command) => {
      void getDeps().setDefaultChatPermissions(command.permissionMode).catch((error) => {
        warnChatSendDebug('chat-bridge:set-default-chat-permissions-failed', {
          permissionMode: command.permissionMode,
          message: error instanceof Error ? error.message : String(error),
        })
      })
      return { handled: true }
    },
  }

  const handleCommandPayload = (rawPayload: unknown) => {
    if (disposed) return
    const command = toChatPageCommand(rawPayload)
    logChatSendDebug('chat-bridge:command-payload', summarizeChatPageCommand(command))
    if (!command) return
    const handler = commandHandlers[command.type] as (command: ChatPageCommand) => CommandOutcome
    const outcome = handler(command)
    if (!outcome.handled) {
      warnChatSendDebug('chat-bridge:command-unhandled', { type: command.type, reason: outcome.reason })
    }
  }
  // Attach the surface→host chat:command listener robustly. `internalPages` is
  // a native-provided bridge whose `onMessage` is frequently NOT ready at
  // install time for restored/background chat tabs. Mirror the radius-core host
  // bridge: retry refreshInfo()/whenReady() until onMessage exists, then attach
  // once. Because this install is keyed on the webContents lifetime (never on
  // render data), the retry loop now runs to completion instead of being
  // cancelled mid-flight by churn — the fix for "can't submit on stale tabs".
  let chatCommandListenerCleanup: (() => void) | null = null
  const attachChatCommandListener = (): boolean => {
    if (chatCommandListenerCleanup) return true
    const pages = wc.internalPages
    if (typeof pages?.onMessage !== 'function') return false
    if (!chatCommandListenerCleanup) {
      chatCommandListenerCleanup = pages.onMessage('chat:command', handleCommandPayload)
      logChatSendDebug('chat-bridge:command-listener-attached', {
        browserTabId: getTab()?.tabId ?? -1,
        webContentsId: wc.id,
      })
    }
    return true
  }
  const commandCleanups: Array<() => void> = [
    () => chatCommandListenerCleanup?.(),
    clearHostReadySnapshotFallback,
    () => getDeps().setPopoverPreviewTabId(null),
    () => {
      pendingChatActionFocusRequestId += 1
      for (const timerId of pendingChatActionFocusTimerIds) window.clearTimeout(timerId)
      pendingChatActionFocusTimerIds.clear()
    },
  ]
  if (!attachChatCommandListener()) {
    void (async () => {
      for (let attempt = 0; attempt < 40; attempt += 1) {
        if (disposed || chatCommandListenerCleanup) return
        try { await wc.internalPages?.refreshInfo?.() } catch { /* retry */ }
        if (disposed) return
        if (attachChatCommandListener()) return
        try { await wc.internalPages?.whenReady?.() } catch { /* retry */ }
        if (disposed) return
        if (attachChatCommandListener()) return
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
    })()
  }
  commandCleanups.push(subscribeProjectGitSurfaceStatus((projectPath) => {
    const selected = selectedSession?.identity
    const context = selectedSession?.context
    if (!selected || !context) return
    const activeTab = getTab()
    const extras = getDeps().getBrowserTabExtras(selected.browserTabId ?? activeTab?.tabId ?? -1)
    const resolvedProjectPath = buildProjectSnapshot(context, extras).projectPath
    debugProjectGitBranchSync('chat-host:surface-status-changed', {
      eventProjectPath: projectPath,
      resolvedProjectPath,
      contextProjectPath: context.identity.projectPath ?? null,
      extrasProjectPath: extras?.projectPath ?? null,
      selectedBrowserTabId: selected.browserTabId ?? null,
      activeBrowserTabId: activeTab?.tabId ?? null,
      chatId: selected.conversation.id,
      matchesActiveProject: resolvedProjectPath === projectPath,
    })
    if (resolvedProjectPath !== projectPath) return
    debugProjectGitBranchSync('chat-host:surface-status-send-snapshot', {
      projectPath,
      chatId: selected.conversation.id,
    })
    sendChatSnapshot(
      selected.conversation.id,
      true,
      selected.conversation.label,
      selected,
      context,
    )
  }))
  const postTerminalToggleToInternalPage = (options: { focusIfOpen?: boolean } = {}) => {
    const payload = options.focusIfOpen === true ? { focusIfOpen: true } : {}
    if (typeof wc.sendToInternalPage === 'function') {
      wc.sendToInternalPage('newtab:toggle-terminal', payload)
      return
    }
    if (typeof wc.internalPages?.postMessage === 'function') {
      wc.internalPages.postMessage('newtab:toggle-terminal', payload)
      return
    }
    if (typeof wc.internalPages?.send === 'function') {
      wc.internalPages.send('newtab:toggle-terminal', payload)
    }
  }
  // Every installed bridge hears these window events; only the bridge whose
  // own tab is targeted posts to its page.
  const onTerminalToggle = (event: Event) => {
    const detail = (event as CustomEvent<{ browserTabId?: number; focusIfOpen?: boolean }>).detail
    if (detail?.browserTabId !== getTab()?.tabId) return
    postTerminalToggleToInternalPage({ focusIfOpen: detail?.focusIfOpen === true })
  }
  for (const channel of ['browser-shell:newtab-terminal-toggle', 'browser-shell:project-terminal-toggle']) {
    window.addEventListener(channel, onTerminalToggle)
    commandCleanups.push(() => window.removeEventListener(channel, onTerminalToggle))
  }
  const rawWebContents = wc as InternalPageRawIpcWebContents
  if (
    typeof rawWebContents.addEventListener === 'function' &&
    typeof rawWebContents.removeEventListener === 'function'
  ) {
      const onRawIpcMessage = ((event: Event) => {
        const rawEvent = event as Event & { channel?: unknown; args?: unknown }
        if (rawEvent.channel !== CONTENT_VIEW_INTERNAL_PAGE_CHANNEL) return
        const envelope = toInternalPageMessageEnvelope(rawEvent.args)
        if (envelope?.channel !== 'chat:command') return
        // Electron relays each contentViewPage.postMessage to BOTH the
        // internalPages.onMessage bridge and this raw ipc-message event. The
        // onMessage listener is canonical (and hardened with retry); this
        // raw-IPC path is only a fallback for runtimes/timings where onMessage
        // hasn't attached yet. Once it has, ignore the duplicate here so each
        // command is delivered exactly once (dedup stays only as a backstop).
        if (chatCommandListenerCleanup) return
        logChatSendDebug('chat-bridge:raw-ipc-command', {
          webContentsId: wc.id,
          browserTabId: getTab()?.tabId ?? -1,
        })
        handleCommandPayload(envelope.args)
      }) as EventListener
    rawWebContents.addEventListener('ipc-message', onRawIpcMessage)
    commandCleanups.push(() => rawWebContents.removeEventListener?.('ipc-message', onRawIpcMessage))
  }

  const runChatReadyForUrl = (url: string | undefined) => {
    if (disposed) return
    const activeTab = getTab()
    if (!activeTab) return
    const resolvedUrl = url ?? activeTab.url
    if (!isChatPageUrl(resolvedUrl)) return
    const urlChatId = parseChatPageUrl(resolvedUrl)
    handleReady(urlChatId)
  }

  // A deferred resend of the active tab's chat snapshot. Both the runtime
  // settings store and the tab-extras store can change a chat surface's
  // authoritative state (runtime selection, attached project/worktree) without
  // any page command, so they nudge this to re-run handleReady on the next
  // tick. Deferring one tick lets the host's React commit land first so the
  // resent snapshot reflects the freshly migrated conversation context.
  let activeTabSnapshotRefreshTimer: ReturnType<typeof setTimeout> | null = null
  const scheduleActiveTabSnapshotRefresh = () => {
    if (activeTabSnapshotRefreshTimer) clearTimeout(activeTabSnapshotRefreshTimer)
    activeTabSnapshotRefreshTimer = setTimeout(() => {
      activeTabSnapshotRefreshTimer = null
      // Settings and Git changes only need a fresh snapshot. Reading
      // durable history is reserved for a page ready/reload or a new binding.
      runChatReadyForUrl(getTab()?.url)
    }, 0)
  }
  chatSnapshotRefreshByWebContentsId.set(wc.id, scheduleActiveTabSnapshotRefresh)
  commandCleanups.push(() => {
    if (chatSnapshotRefreshByWebContentsId.get(wc.id) === scheduleActiveTabSnapshotRefresh) {
      chatSnapshotRefreshByWebContentsId.delete(wc.id)
    }
  })

  // whenReady() and observeState() both report the *same* initial ready event
  // when the bridge installs before the contentview is ready (a fresh load),
  // which would run handleReady — and thus bindLiveSession —
  // twice in one tick. Dedupe with a per-load flag that is reset whenever the
  // page leaves the ready state (a reload), so reload recovery still re-fires.
  let readyHandledForCurrentLoad = false
  const handleBecameReady = (url: string | undefined) => {
    if (readyHandledForCurrentLoad) return
    readyHandledForCurrentLoad = true
    runChatReadyForUrl(url)
  }

  void wc.internalPages?.whenReady?.().then(() => handleBecameReady(getTab()?.url)).catch(() => {})

  // Re-run recovery for each committed document. whenReady() resolves only
  // once, and the native handle can remain ready across a same-URL reload.
  let lastObservedReady = false
  let hasReadyChatDocument = Boolean(wc.internalPages?.getInfo?.())
  const handleChatDocumentChanged = () => {
    // Native handle readiness can remain true across a same-URL reload. The
    // committed document event is authoritative; provisional navigation is
    // not. Keep the initial document's prefetched history, but fence reloads.
    if (!hasReadyChatDocument) return
    hasReadyChatDocument = false
    readyHandledForCurrentLoad = false
    lastObservedReady = false
    historyBindingGeneration += 1
    resetDocumentReadyState()
  }
  const handleChatDocumentReady = () => {
    hasReadyChatDocument = true
    handleBecameReady(getTab()?.url)
  }
  wc.addEventListener?.('internal-page-document-changed', handleChatDocumentChanged)
  wc.addEventListener?.('internal-page-ready', handleChatDocumentReady)
  commandCleanups.push(() => {
    wc.removeEventListener?.('internal-page-document-changed', handleChatDocumentChanged)
    wc.removeEventListener?.('internal-page-ready', handleChatDocumentReady)
  })
  const cleanupChatStateObserver = wc.observeState?.((state) => {
    const ready = state.ready === true
    // A reload drops ready to false before going true again; clear the dedupe
    // flag so the next becameReady transition recovers the restored chat.
    if (!ready) {
      readyHandledForCurrentLoad = false
      if (lastObservedReady) {
        hasReadyChatDocument = false
        historyBindingGeneration += 1
        resetDocumentReadyState()
      }
    }
    const becameReady = ready && !lastObservedReady
    lastObservedReady = ready
    if (becameReady) handleBecameReady(state.url)
  }) ?? null
  if (cleanupChatStateObserver) commandCleanups.push(cleanupChatStateObserver)

  // Runtime defaults are derived from the settings store and then exposed
  // through React host callbacks. The external-store subscriber fires before
  // React commits the host re-render, so defer the snapshot refresh one tick;
  // otherwise existing chat pages can receive the old runtime and stay stale
  // until a later command (for example submit) re-reads fresh host deps.
  let lastRuntimeSettingsSignature = settingsPreferencesRuntimeSignature(settingsPreferencesStore.getSnapshot())
  commandCleanups.push(settingsPreferencesStore.subscribe(() => {
    const nextRuntimeSettingsSignature = settingsPreferencesRuntimeSignature(settingsPreferencesStore.getSnapshot())
    if (nextRuntimeSettingsSignature === lastRuntimeSettingsSignature) return
    lastRuntimeSettingsSignature = nextRuntimeSettingsSignature
    scheduleActiveTabSnapshotRefresh()
  }))

  // Attaching, clearing, or switching the active tab's project/worktree updates
  // the tab-extras store but issues no chat:command, so without this the chat
  // surface keeps rendering the previous `surface.project` — its dropdown label
  // and checked row never move even though the tab is re-grouped onto the new
  // worktree. Resend the snapshot whenever the active tab's project-attachment
  // fields change so the surface picks up the new worktree. Changes to other
  // tabs' extras leave the active-tab signature untouched and are ignored.
  const activeTabProjectAttachmentSignature = (): string => {
    const activeTab = getTab()
    if (!activeTab) return ''
    const extras = browserShellTabExtrasStore.getExtras(activeTab.tabId)
    return [
      extras?.projectPath ?? '',
      extras?.projectLabel ?? '',
      extras?.workspaceKind ?? '',
      extras?.workspaceId ?? '',
      extras?.sourceProjectPath ?? '',
      extras?.worktreeStatus ?? '',
      extras?.worktreeError ?? '',
      extras?.worktreeRetrying ? 'retrying' : '',
    ].join('\u0000')
  }
  let lastActiveTabProjectAttachmentSignature = activeTabProjectAttachmentSignature()
  commandCleanups.push(browserShellTabExtrasStore.subscribe(() => {
    const nextSignature = activeTabProjectAttachmentSignature()
    if (nextSignature === lastActiveTabProjectAttachmentSignature) return
    lastActiveTabProjectAttachmentSignature = nextSignature
    scheduleActiveTabSnapshotRefresh()
  }))

  return () => {
    disposed = true
    unsubscribeProjectGitLiveStatus?.()
    if (activeTabSnapshotRefreshTimer) clearTimeout(activeTabSnapshotRefreshTimer)
    for (const cleanup of commandCleanups) cleanup()
  }
}
