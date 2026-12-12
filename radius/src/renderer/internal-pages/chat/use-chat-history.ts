import { useAsyncQuestionFlow } from '@renderer/features/chat/components/use-async-question-flow'
import React from 'react'
import { positionFirstMessageEntrance } from './first-message-entrance'
import type { ChatPageCommand } from '@shared/internal-pages/contracts/chat'
import { shouldPersistChatRuntimeDefault } from '@shared/internal-pages/chat-runtime-default-routing'
import { useChatViewport } from './use-chat-viewport'
import { useSurfaceChatTurns } from './use-surface-chat-turns'
import { derivePlanProgressState } from '@renderer/features/chat/plan-progress/plan-progress-model'
import {
  buildChatInputPromptHistoryEntries, buildModelChangeEvents, buildPendingPermissionSurface,
  buildUserMessageEntryRecords, canSteerActiveAgentRuns, filterReplacedAgentRuns,
  type UserMessageEntryRecord,
} from '@renderer/features/chat/components/chat-surface.helpers'
import { useConversationSources } from '@renderer/features/chat/components/use-conversation-sources'
import { useBrowserShellMessageAttachmentPreviews } from '@renderer/features/chat/input/browser-shell-image-attachments'
import {
  getConfirmedUserMessageIds, isPendingUserMessageConfirmed, pendingMessageToEntry,
} from './pending-user-message-reconciliation'
import {
  buildHistoricalMessageAgentRuns,
  maskPendingHistoricalAgentRuns,
  mergeHistoricalAndLiveAgentRuns,
} from './historical-agent-runs'
import { createClientMessageId } from './chat-send-payload'
import type { ChatPageBridge } from './use-chat-page-bridge'
import type { ChatComposerState } from './use-chat-composer-state'

export type ChatHistory = ReturnType<typeof useChatHistory>

export function useChatHistory({ bridge, composerState }: {
  bridge: ChatPageBridge
  composerState: ChatComposerState
}) {
  const {
    confirmedMessages, resolvedChatId, snapshot, firstChatSubmit, chatCommandResultWaiter,
    setPendingUserMessages, isStartingChat, pendingUserMessages, isInternalChatPageVisible,
    hostVisibilityState, post, postChatCommand, canPreloadLayoutPlans, startSubmitError,
    pageContextBootstrap, state,
  } = bridge
  const {
    firstMessageSourceTopRef, setRecoveryRetryError, recoveryRetryError, dismissedErrorMessage,
    isStartSubmitPending,
  } = composerState

  const confirmedClientMessageIds = React.useMemo(
    () => getConfirmedUserMessageIds(confirmedMessages),
    [confirmedMessages],
  )

  React.useEffect(() => {
    if (!resolvedChatId) return
    const tabId = snapshot?.conversation?.browserTabId
    if (typeof tabId === 'number') {
      firstChatSubmit.reconcile(confirmedClientMessageIds, resolvedChatId, tabId)
    }
    chatCommandResultWaiter.reconcile(confirmedClientMessageIds, resolvedChatId)
  }, [confirmedClientMessageIds, resolvedChatId, snapshot?.conversation?.browserTabId,
    firstChatSubmit, chatCommandResultWaiter])

  React.useEffect(() => {
    setPendingUserMessages((current) => {
      if (!current.length) return current
      const pending = current.filter((message) => !isPendingUserMessageConfirmed(message, confirmedClientMessageIds))
      return pending.length === current.length ? current : pending
    })
  }, [confirmedClientMessageIds, setPendingUserMessages])

  // The surface owns its own reducer and subscribes directly to the raw turn
  // event stream (relayed by the host, fanned out by main). Current pages
  // advertise that capability in every ready command, so the host never sends
  // the deprecated agentRuns fallback to this bundle.
  const surfaceTurns = useSurfaceChatTurns(
    resolvedChatId,
    snapshot?.session?.activeTurnId ?? null,
    snapshot?.context?.identity.sessionId ?? null,
    snapshot?.session?.activeTurnIndex ?? null,
  )
  const liveAgentRuns = surfaceTurns.agentRuns
  const isStreaming = isStartingChat || surfaceTurns.isStreaming || snapshot?.session?.isStreaming === true
  React.useEffect(() => {
    if (!isStreaming) return
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [isStreaming])
  React.useEffect(() => {
    // An accepted first message can precede the surface's live subscription.
    // Idle snapshots in that interval must not turn off the busy indicator.
    if (surfaceTurns.isStreaming || surfaceTurns.end || snapshot?.session?.lastTurnEnd
      || snapshot?.session?.errorMessage) firstChatSubmit.finishStarting()
  }, [firstChatSubmit, surfaceTurns.isStreaming, surfaceTurns.end,
    snapshot?.session?.lastTurnEnd, snapshot?.session?.errorMessage])
  const historicalMessageAgentRuns = React.useMemo(
    () => buildHistoricalMessageAgentRuns(confirmedMessages, isStreaming),
    [confirmedMessages, isStreaming],
  )
  const pendingViewportProjectionTurnIndexesSignature = React.useMemo(() => {
    const projectedRootTurnIndexes = new Set<number>()
    for (const run of liveAgentRuns) {
      if (run.origin !== 'agent') projectedRootTurnIndexes.add(run.turnIndex)
    }
    const unavailableTurnIndexes = new Set(
      surfaceTurns.viewportProjectionUnavailableTurnIndexes ?? [],
    )

    // Keep every historical-only row in the same bounded loading
    // presentation until its rich projection is ready. Restricting the mask
    // to the *current* viewport made rows oscillate between a short loading
    // state and an obsolete multi-thousand-pixel durable fallback as measured
    // heights moved the virtual range. That feedback loop could both exceed
    // React's update-depth limit and teleport the reader. Recent/raw-hydrated
    // rows already have a root run and unavailable projections deliberately
    // fall back to their durable final text.
    const pendingTurnIndexes: number[] = []
    for (const run of historicalMessageAgentRuns) {
      if (
        !projectedRootTurnIndexes.has(run.turnIndex)
        && !unavailableTurnIndexes.has(run.turnIndex)
      ) {
        pendingTurnIndexes.push(run.turnIndex)
      }
    }
    return pendingTurnIndexes.join(',')
  }, [
    historicalMessageAgentRuns,
    liveAgentRuns,
    surfaceTurns.viewportProjectionUnavailableTurnIndexes,
  ])
  const pendingViewportProjectionTurnIndexes = React.useMemo(
    () => new Set(
      pendingViewportProjectionTurnIndexesSignature
        ? pendingViewportProjectionTurnIndexesSignature.split(',').map(Number)
        : [],
    ),
    [pendingViewportProjectionTurnIndexesSignature],
  )
  const visibleHistoricalMessageAgentRuns = React.useMemo(
    () => maskPendingHistoricalAgentRuns(
      historicalMessageAgentRuns,
      pendingViewportProjectionTurnIndexes,
      surfaceTurns.viewportRenderManifestsByTurnIndex,
      confirmedMessages,
      surfaceTurns.viewportLayoutPlansByTurnIndex,
    ),
    [
      confirmedMessages,
      historicalMessageAgentRuns,
      pendingViewportProjectionTurnIndexes,
      surfaceTurns.viewportRenderManifestsByTurnIndex,
      surfaceTurns.viewportLayoutPlansByTurnIndex,
    ],
  )

  // Drop runs a streaming resubmit has already superseded before the surface
  // reducer prunes them, so the failed run never flashes as "Working for 1s"
  // for the one frame between isStreaming flipping true and the prune effect.
  const activeTurnIndex = snapshot?.session?.activeTurnIndex
  const activeTurnId = snapshot?.session?.activeTurnId
  const surfaceAgentRuns = React.useMemo(
    () => filterReplacedAgentRuns(
      mergeHistoricalAndLiveAgentRuns(visibleHistoricalMessageAgentRuns, liveAgentRuns),
      { isStreaming, activeTurnIndex, activeTurnId },
    ),
    [activeTurnId, activeTurnIndex, isStreaming, liveAgentRuns, visibleHistoricalMessageAgentRuns],
  )

  // User-message entries align to the authoritative run turns: each entry's
  // turnIndex/turnId comes from the runs (which carry the host turnId), not from
  // a non-steer message counter that desynced under steering.
  const userMessageEntryRecordsRef = React.useRef<readonly UserMessageEntryRecord[]>([])
  const userMessageEntryRecords = React.useMemo(
    () => buildUserMessageEntryRecords(
      confirmedMessages,
      userMessageEntryRecordsRef.current,
      surfaceAgentRuns,
    ),
    [confirmedMessages, surfaceAgentRuns],
  )
  React.useLayoutEffect(() => {
    userMessageEntryRecordsRef.current = userMessageEntryRecords
  }, [userMessageEntryRecords])
  const userMessageEntries = React.useMemo(() => {
    const entries = userMessageEntryRecords.map((record) => record.entry)
    const pendingEntries = pendingUserMessages
      .filter((message) => !isPendingUserMessageConfirmed(message, confirmedClientMessageIds))
      .map((message, index) => pendingMessageToEntry(
        message,
        index,
        confirmedMessages.length,
        entries.length,
      ))
    return [...entries, ...pendingEntries]
  }, [confirmedClientMessageIds, confirmedMessages.length, pendingUserMessages, userMessageEntryRecords])
  React.useLayoutEffect(() => {
    const sourceTop = firstMessageSourceTopRef.current
    if (sourceTop === null) return
    const frame = document.querySelector<HTMLElement>(
      '.internal-chat-surface [data-first-user-message-entrance]',
    )
    if (!frame) return
    positionFirstMessageEntrance(frame, sourceTop)
    firstMessageSourceTopRef.current = null
  }, [firstMessageSourceTopRef, userMessageEntries])
  const promptHistoryEntries = React.useMemo(
    () => buildChatInputPromptHistoryEntries(userMessageEntries),
    [userMessageEntries],
  )

  const modelChangeEvents = React.useMemo(
    () => buildModelChangeEvents(userMessageEntries),
    [userMessageEntries],
  )
  const canSteerActiveTurn = isStreaming && canSteerActiveAgentRuns(surfaceAgentRuns, snapshot?.session?.activeTurnId ?? null)
  const pendingPermissionSurface = React.useMemo(
    () => isInternalChatPageVisible
      ? buildPendingPermissionSurface(surfaceAgentRuns)
      : {
          pendingPermissionItem: null,
          transcriptAgentRuns: surfaceAgentRuns,
        },
    [isInternalChatPageVisible, surfaceAgentRuns],
  )
  const pendingQuestionPermissionId =
    pendingPermissionSurface.pendingPermissionItem?.permissionRequest?.kind === 'question'
      ? pendingPermissionSurface.pendingPermissionItem.permissionRequest.permissionId
      : null
  React.useEffect(() => {
    if (!pendingQuestionPermissionId || hostVisibilityState?.active !== true) return
    post('chat:command', {
      type: 'focus-chat-action',
      browserTabId: hostVisibilityState.browserTabId,
      actionKind: 'question',
      actionId: pendingQuestionPermissionId,
    } satisfies ChatPageCommand)
  }, [hostVisibilityState?.active, hostVisibilityState?.browserTabId, pendingQuestionPermissionId, post])
  const sendAsyncQuestionAnswer = React.useCallback(async (text: string, expectedTurnId: string) => {
    if (!resolvedChatId) throw new Error('No conversation is available.')
    const clientMessageId = createClientMessageId()
    const result = chatCommandResultWaiter.wait(clientMessageId, {
      operation: 'question-answer', conversationId: resolvedChatId, turnId: expectedTurnId,
    })
    try {
      postChatCommand({ type: 'steer', chatId: resolvedChatId, clientMessageId, text, preserveDraft: true, expectedTurnId })
    } catch (error) {
      chatCommandResultWaiter.settle({ clientMessageId, ok: false,
        error: error instanceof Error ? error.message : String(error) })
    }
    const response = await result
    if (!response.ok) throw new Error(response.error ?? 'Your answer could not be delivered.')
  }, [chatCommandResultWaiter, postChatCommand, resolvedChatId])
  const asyncQuestion = useAsyncQuestionFlow({
    conversationId: resolvedChatId ?? '',
    isStreaming,
    agentRuns: surfaceAgentRuns,
    activeTurnId: snapshot?.session?.activeTurnId ?? null,
    onSend: sendAsyncQuestionAnswer,
  })
  const transcriptAgentRuns = pendingPermissionSurface.transcriptAgentRuns

  // Hand the transcript the real streaming state even while the native tab is
  // hidden. Forcing `false` for a hidden tab turned the live turn's Working
  // block into a collapsed "Worked" disclosure (re-parenting the in-progress
  // final text out of it) and back again on tab return, so the drawer
  // re-animated open and rows re-entered every time the user switched back.
  // Hidden pages already stop their rAF loops (auto-scroll, text drain), so no
  // background work is saved by lying about the stream state.
  const transcriptIsStreaming = isStreaming
  const activePlanTurn = isStreaming && (!pendingPermissionSurface.pendingPermissionItem || pendingPermissionSurface.pendingPermissionItem.permissionRequest?.kind === 'question')
    ? {
        turnId: snapshot?.session?.activeTurnId ?? null,
        turnIndex: snapshot?.session?.activeTurnIndex ?? null,
      }
    : null
  const planProgressState = React.useMemo(
    () => derivePlanProgressState(
      transcriptAgentRuns,
      activePlanTurn?.turnIndex ?? null,
      activePlanTurn?.turnId ?? null,
      surfaceTurns.planProgress,
    ),
    [activePlanTurn?.turnId, activePlanTurn?.turnIndex, surfaceTurns.planProgress, transcriptAgentRuns],
  )
  const visibleTranscriptAgentRuns = planProgressState.transcriptAgentRuns
  const handleVirtualizedTurnIndexesChange = useChatViewport({
    chatId: resolvedChatId,
    entries: userMessageEntries,
    canPreloadLayoutPlans,
    ensureRichSurfaceTurns: surfaceTurns.ensureRichTurns,
    preloadSurfaceTurnLayoutPlans: surfaceTurns.preloadLayoutPlans,
  })

  // Keep the same bounded virtual DOM mounted while the native tab is hidden.
  // Replacing every visible agent body with a placeholder saved little beyond
  // row virtualization, but guaranteed a blank/skeleton frame on tab return.
  // Hidden tabs stop requesting new rich projections; their existing viewport
  // rows remain intact and all offscreen rows remain unmounted.
  const transcriptVirtualization = React.useMemo(() => ({
    ...(isInternalChatPageVisible
      ? { onVisibleTurnIndexesChange: handleVirtualizedTurnIndexesChange }
      : {}),
  }), [handleVirtualizedTurnIndexesChange, isInternalChatPageVisible])
  const citationSources = useConversationSources(snapshot?.conversation?.id ?? resolvedChatId)
  const messageAttachmentPreviewUrls = useBrowserShellMessageAttachmentPreviews(confirmedMessages)

  React.useEffect(() => {
    setRecoveryRetryError(null)
  }, [resolvedChatId, setRecoveryRetryError, snapshot?.session?.errorMessage])
  const visibleError = React.useMemo(() => {
    const errorMessage = startSubmitError
      ?? (recoveryRetryError?.chatId === resolvedChatId ? recoveryRetryError.message : null)
      ?? snapshot?.session?.errorMessage?.trim()
    if (!errorMessage || dismissedErrorMessage === errorMessage) return null
    return new Error(errorMessage)
  }, [dismissedErrorMessage, recoveryRetryError, resolvedChatId, snapshot?.session?.errorMessage, startSubmitError])

  // While an existing conversation is still resolving — we have a chat id (from
  // the URL) but the host snapshot hasn't arrived yet — don't flash the new-chat
  // hero; it would briefly replace the chat on every reload. A chat with no id
  // yet is a genuine new chat and should show the start surface immediately.
  const isFreshPageChat = pageContextBootstrap.fresh && pageContextBootstrap.seed?.chatId === resolvedChatId
  const isResolvingExistingChat = snapshot === null && Boolean(resolvedChatId) && !isFreshPageChat
  const isStartSurface = (
    !isResolvingExistingChat
    && state?.exists !== false
    && userMessageEntries.length === 0
    && transcriptAgentRuns.length === 0
    && !isStreaming
    && !visibleError
    && !pendingPermissionSurface.pendingPermissionItem
  )
  const shouldUpdateSharedRuntimeDefaults = shouldPersistChatRuntimeDefault(
    resolvedChatId,
    isStartSurface,
  )
  // Project controls belong to the empty state, not the conversation composer.
  const shouldUseStartComposerController = isStartSurface
  const shouldRenderStartComposerControls = isStartSurface && !isStartSubmitPending

  return {
    surfaceTurns, isStreaming, surfaceAgentRuns, userMessageEntries, promptHistoryEntries,
    modelChangeEvents, canSteerActiveTurn, pendingPermissionSurface, asyncQuestion,
    transcriptAgentRuns, transcriptIsStreaming, planProgressState, visibleTranscriptAgentRuns,
    transcriptVirtualization, citationSources, messageAttachmentPreviewUrls, visibleError,
    isResolvingExistingChat, isStartSurface, shouldUpdateSharedRuntimeDefaults,
    shouldUseStartComposerController, shouldRenderStartComposerControls,
  }
}
