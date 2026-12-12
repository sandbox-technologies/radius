import { browserShellRadiusTurnStore } from './browser-shell-radius-turn-store'
import { setUnthrottledInterval } from '../lib/unthrottled-interval'
import {
  CHAT_TURN_HYDRATE_MAX_EVENT_COUNT,
  CHAT_TURN_HYDRATE_MAX_PAYLOAD_BYTES,
  CHAT_TURN_HYDRATE_MAX_RECENT_TURNS,
} from '@shared/chat/contracts'
import {
  attachBrowserShellChatTurnControl,
  observeBrowserShellChatTurn,
} from '../transport/browser-shell-chat-turn-subscription'

export interface BrowserShellChatTurnSessionRef {
  scopeId: string
  sessionId: string
  conversationId: string
}

export function attachVisibleBrowserShellActiveTurnControl({
  scopeId,
  sessionId,
  conversationId,
  surfaceId,
}: BrowserShellChatTurnSessionRef & { surfaceId: string }): (() => void) | null {
  const snapshot = browserShellRadiusTurnStore.getSnapshot(scopeId, sessionId)
  const activeTurnId = snapshot.activeTurnId
  if (!snapshot.isStreaming || !activeTurnId) return null
  const attachment = attachBrowserShellChatTurnControl(
    activeTurnId,
    conversationId,
    surfaceId,
    'visible-surface',
  )
  return () => attachment.release()
}

export interface BrowserShellChatTurnHydrationRef extends BrowserShellChatTurnSessionRef {
  conversationId: string
  projectPath?: string | null
  shouldHydrate?: () => boolean
  /** Hydrate only the most-recent N turns; earlier turns load on demand. */
  recentTurnLimit?: number
}

export function subscribeHydratedBrowserShellActiveTurn({
  scopeId,
  sessionId,
  conversationId,
}: BrowserShellChatTurnSessionRef): (() => void) | null {
  const snapshot = browserShellRadiusTurnStore.getSnapshot(scopeId, sessionId)
  const activeTurnId = snapshot.activeTurnId
  if (!snapshot.activeTurnHydrated || !snapshot.isStreaming || !activeTurnId) return null

  let disposed = false
  const observer = observeBrowserShellChatTurn(activeTurnId, conversationId, 'hydrated-surface')
  const applyEvents = (
    events: Parameters<typeof browserShellRadiusTurnStore.applyEvents>[0]['events'],
  ) => {
    if (disposed || events.length === 0) return
    browserShellRadiusTurnStore.applyEvents({
      scopeId,
      sessionId,
      turnId: activeTurnId,
      events,
    })
  }
  const endTurn = (
    end: Parameters<typeof browserShellRadiusTurnStore.endTurn>[0]['end'],
  ) => {
    if (disposed) return
    browserShellRadiusTurnStore.endTurn({
      scopeId,
      sessionId,
      turnId: activeTurnId,
      end,
    })
  }
  let resuming = false
  const resume = async () => {
    if (disposed || resuming) return
    resuming = true
    try {
      const response = await window.browserShell.chatTurnResume({
        turnId: activeTurnId,
        afterSeq: browserShellRadiusTurnStore.lastSequence(scopeId, sessionId, activeTurnId),
      })
      if (!response.ok || disposed) return
      applyEvents(response.events)
      if (response.end) endTurn(response.end)
    } catch {
      // The normal transport path owns user-facing errors. Resume only keeps
      // recovered active turns live after a renderer or internal-page refresh.
    } finally {
      resuming = false
    }
  }

  const offEvents = window.browserShell.onChatTurnEvents(activeTurnId, (payload) => {
    applyEvents(payload.events)
  })
  const offEnd = window.browserShell.onChatTurnEnd(activeTurnId, endTurn)
  const stopPoll = setUnthrottledInterval(() => {
    void resume()
  }, 2_000)
  void resume()

  return () => {
    disposed = true
    offEvents()
    offEnd()
    stopPoll()
    observer.release()
  }
}

export async function hydrateBrowserShellChatTurnJournal({
  conversationId,
  projectPath,
  shouldHydrate,
  scopeId,
  sessionId,
  recentTurnLimit,
}: BrowserShellChatTurnHydrationRef): Promise<boolean> {
  const existingTurnSnapshot = browserShellRadiusTurnStore.getSnapshot(scopeId, sessionId)
  if (existingTurnSnapshot.isStreaming || browserShellRadiusTurnStore.hasHistory(scopeId, sessionId)) {
    return false
  }

  const response = await window.browserShell.chatTurnHydrate({
    conversationId,
    recentTurnLimit: recentTurnLimit ?? CHAT_TURN_HYDRATE_MAX_RECENT_TURNS,
    maxEventCount: CHAT_TURN_HYDRATE_MAX_EVENT_COUNT,
    maxPayloadBytes: CHAT_TURN_HYDRATE_MAX_PAYLOAD_BYTES,
  })
  if (!response.ok || response.turns.length === 0) return false
  if (shouldHydrate && !shouldHydrate()) return false

  browserShellRadiusTurnStore.hydrateSession({
    scopeId,
    sessionId,
    conversationId,
    projectPath: projectPath?.trim() || null,
    turns: response.turns.map((turn) => ({
      turnId: turn.turnId,
      requestId: turn.requestId,
      status: turn.status,
      activeTurnIndex: turn.activeTurnIndex,
      events: turn.events,
      end: turn.end,
    })),
  })
  return true
}
