import { CORONA_ERROR_CODES, CoronaApiError, type CoronaErrorCode } from '../radius-core-surfaces/corona-api'
import type { SentryTelemetryClient } from './sentry-telemetry-adapter-core'

const issueLevels = {
  'submit.ack_timeout': 'warning',
  'submit.start_timeout': 'warning',
  'command.ack_timeout': 'warning',
  'bridge.channel_not_allowed': 'error',
  'bridge.send_failed': 'error',
  'submit.rejected': 'error',
  'host.rejected': 'error',
  'subscription.failed': 'warning',
  'metadata.failed': 'warning',
  'worktree.failed': 'error',
  'workspace.unresolved': 'error',
  'workspace.binding_mismatch': 'error',
  'workspace.split_failed': 'warning',
  'stream.hydrate_failed': 'warning',
  'stream.backfill_failed': 'warning',
  'stream.final_backfill_failed': 'warning',
  'stream.sequence_gap': 'warning',
  'stream.flush_delayed': 'warning',
} as const

export type ChatDeliveryStage = keyof typeof issueLevels
  | 'diagnostics.ready' | 'submit.started' | 'submit.retry' | 'submit.accepted'
  | 'host.received' | 'host.accepted' | 'subscription.attached' | 'subscription.released'
  | 'worktree.retry' | 'worktree.settled' | 'page.visibility'
  | 'stream.attached' | 'stream.ended'
  | 'workspace.resolved' | 'workspace.bound'

export type ChatWorkspaceEntryPoint = 'page-chat-split' | 'new-split' | 'chat-current' | 'chat-new-tab' | 'chat-split' | 'tab-metadata-sync'

// Deliberately excludes prompts, attachments, metadata payloads, paths, URLs,
// and arbitrary exception messages. The allowlist also applies at runtime.
export interface ChatDeliveryContext {
  clientMessageId?: string
  browserTabId?: number
  webContentsId?: number
  conversationId?: string | null
  turnId?: string
  operationId?: string
  operation?: 'question-answer' | 'resubmit' | 'context-recovery' | 'send'
  channel?: string
  groupId?: string | null
  attempt?: number
  elapsedMs?: number
  afterSeq?: number
  eventCount?: number
  reason?: string
  status?: string
  retrying?: boolean
  pageVisible?: boolean
  active?: boolean
  documentVisible?: boolean
  entryPoint?: ChatWorkspaceEntryPoint
  workspaceSource?: 'group' | 'tab' | 'scratch' | 'native'
  workspaceKind?: 'project' | 'worktree' | 'scratch'
  correctedTabProject?: boolean
  cwdMatches?: boolean
  metadataMatches?: boolean
}

const contextKeys: ReadonlyArray<keyof ChatDeliveryContext> = [
  'clientMessageId', 'browserTabId', 'webContentsId', 'conversationId', 'turnId',
  'operationId', 'operation', 'channel', 'groupId', 'attempt', 'elapsedMs', 'afterSeq', 'eventCount',
  'reason', 'status', 'retrying', 'pageVisible', 'active', 'documentVisible',
  'entryPoint', 'workspaceSource', 'workspaceKind', 'correctedTabProject', 'cwdMatches', 'metadataMatches',
]

// Workspace diagnostics need only bounded outcomes. Correlation identifiers
// remain available locally for deduplication but never leave through a sink.
const workspaceContextKeys: ReadonlyArray<keyof ChatDeliveryContext> = [
  'entryPoint', 'workspaceSource', 'workspaceKind', 'correctedTabProject',
  'cwdMatches', 'metadataMatches', 'reason', 'documentVisible',
]
const workspaceReasons = [
  'group-project-unavailable', 'initial-workspace-seed',
  'native-create-failed', 'conversation-bind-failed',
]

/** Why a stream request failed: a bridge error code, or one of two generic outcomes. */
export type ChatStreamFailureReason = CoronaErrorCode | 'rejected' | 'exception'

const streamFailureStages: ReadonlySet<string> = new Set(['stream.hydrate_failed', 'stream.backfill_failed'])
const streamFailureReasons: readonly string[] = [...CORONA_ERROR_CODES, 'rejected', 'exception']

/**
 * Classify a thrown stream request failure without reading its message. A
 * bridge error contributes only its code; every other value is 'exception'.
 */
export function chatStreamFailureReason(error: unknown): ChatStreamFailureReason {
  return CoronaApiError.is(error) && CORONA_ERROR_CODES.includes(error.code) ? error.code : 'exception'
}

const workspaceDimensions: Record<string, readonly string[]> = {
  entryPoint: ['page-chat-split', 'new-split', 'chat-current', 'chat-new-tab', 'chat-split', 'tab-metadata-sync'],
  workspaceSource: ['group', 'tab', 'scratch', 'native'],
  workspaceKind: ['project', 'worktree', 'scratch'],
}

type Reporter = (stage: ChatDeliveryStage, context: ChatDeliveryContext) => void
type Client = Omit<SentryTelemetryClient, 'captureMessage'> & {
  captureMessage?: (message: string, context: {
    level: 'warning' | 'error'
    tags: Record<string, string>
    extra: Record<string, unknown>
    fingerprint: string[]
  }) => unknown
}

let reporter: Reporter | undefined

/** Installed once by renderer Sentry init; service modules stay SDK-independent. */
export function setChatDeliveryReporter(next: Reporter): () => void {
  const previous = reporter
  reporter = next
  return () => { if (reporter === next) reporter = previous }
}

export function recordChatDeliveryDiagnostic(stage: ChatDeliveryStage, context: ChatDeliveryContext = {}): void {
  try {
    reporter?.(stage, {
      ...context,
      ...(typeof document === 'undefined' ? {} : { documentVisible: document.visibilityState !== 'hidden' }),
    })
  } catch {
    // Observability must never interrupt subscription, delivery, or recovery.
  }
}

export function createChatDeliveryReporter(client: Client, now = Date.now): Reporter {
  const reportedAt = new Map<string, number>()
  return (stage, context) => {
    const data: Record<string, string | number | boolean | null> = { component: 'chat-delivery', stage }
    const workspaceStage = stage.startsWith('workspace.')
    for (const key of workspaceStage ? workspaceContextKeys : contextKeys) {
      const value = context[key]
      if (workspaceDimensions[key] && !workspaceDimensions[key].includes(String(value))) continue
      if (workspaceStage && key === 'reason' && !workspaceReasons.includes(String(value))) continue
      if (key === 'reason' && streamFailureStages.has(stage) && !streamFailureReasons.includes(String(value))) continue
      if (workspaceStage && key !== 'reason' && !workspaceDimensions[key] && typeof value !== 'boolean') continue
      if (typeof value === 'string') data[key] = value.slice(0, 160)
      else if (typeof value === 'boolean' || value === null) data[key] = value
      else if (typeof value === 'number' && Number.isFinite(value)) data[key] = value
    }
    const level = issueLevels[stage as keyof typeof issueLevels]
    // Nobody is watching a hidden document, so a late flush there stays a
    // breadcrumb and a count instead of becoming an issue.
    const localOnly = stage === 'stream.flush_delayed' && context.documentVisible === false
    const workspaceTags = Object.fromEntries(Object.keys(workspaceDimensions)
      .flatMap(key => typeof data[key] === 'string' ? [[key, data[key] as string]] : []))
    client.metrics?.count?.('chat.delivery', 1, { attributes: { stage, ...workspaceTags } })
    if (level) {
      // Hidden reports are limited separately so they cannot use up a visible report's slot.
      const key = `${stage}${localOnly ? ':hidden' : ''}:${context.channel ?? ''}:${context.clientMessageId ?? context.turnId ?? context.operationId ?? context.webContentsId ?? context.browserTabId ?? ''}`
      const at = now()
      const previous = reportedAt.get(key)
      if (previous !== undefined && at - previous < 60_000) return
      if (reportedAt.size >= 256) {
        const oldest = reportedAt.keys().next().value
        if (oldest !== undefined) reportedAt.delete(oldest)
      }
      reportedAt.set(key, at)
    }
    // Routine visibility changes retain aggregate counts without burying failure timelines.
    if (stage === 'page.visibility') return
    const message = `chat.delivery.${stage}`
    client.addBreadcrumb?.({ category: 'chat-delivery', message, level: level ?? 'info', data })
    if (!level) {
      client.logger?.info?.(message, data)
      return
    }
    if (localOnly) return
    if (level === 'error') client.logger?.error?.(message, data)
    else client.logger?.warn?.(message, data)
    client.captureMessage?.(message, {
      level, extra: data, tags: { component: 'chat-delivery', stage,
        ...workspaceTags,
        ...(typeof data.channel === 'string' ? { channel: data.channel } : {}),
        ...(typeof data.operation === 'string' ? { operation: data.operation } : {}),
      },
      fingerprint: ['chat-delivery', stage],
    })
  }
}
