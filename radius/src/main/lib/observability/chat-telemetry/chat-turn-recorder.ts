import type { CanonicalRadiusAgentEvent } from '@inspector/chat-core'
import {
  CHAT_TURN_TELEMETRY_LIMITS,
  CHAT_TURN_TELEMETRY_SCHEMA_VERSION,
  CHAT_TURN_TELEMETRY_TRUNCATION_SUFFIX,
  type ChatTurnTelemetryPayload,
} from '@inspector/contracts'

import { collectTurnMetrics, createTurnMetrics, type TurnMetrics, type ChatTurnTelemetryStart, type ChatTurnTelemetryEnd } from './turn-metrics'
import {
  accessTokenUserId,
  sendChatTurnTelemetry,
  type ChatTelemetryFetch,
  type ChatTelemetrySender,
} from './client'
import {
  readChatTelemetrySettings,
  shouldRecordChatTelemetry,
  type ChatTelemetryEnv,
} from './config'
import { getActiveDomainSkillVersion } from './domain-skill-versions'

/**
 * Chat telemetry, recorded at the chat-turn service: every runtime
 * extension sends its canonical
 * events through the turn service, so one recorder here covers them all and a
 * new harness is recorded without wiring of its own.
 *
 * A finished turn is reported once to the Radius backend: the prompt, the
 * reply, each tool call and the turn's settings. The backend stores it and
 * decides who sent it, from the access token when signed in and from the
 * install id otherwise. The app holds no telemetry credential.
 */

/** Where the app is running, so local and nightly turns can be told from stable ones. */
export type ChatTelemetryAppContext = {
  environment?: string
  appVersion?: string
}

type ChatTurnTelemetryRecorderOptions = {
  env?: ChatTelemetryEnv
  fetch?: ChatTelemetryFetch
  delay?: (ms: number) => Promise<void>
  readShareChatTelemetry?: () => Promise<boolean>
  resolveSender?: () => Promise<ChatTelemetrySender>
  resolveAppContext?: () => Promise<ChatTelemetryAppContext>
  resolveIsPackaged?: () => Promise<boolean | undefined>
}

type TurnRecord = TurnMetrics & {
  context: ChatTurnTelemetryStart
  gate: Promise<boolean>
  /** The account signed in when the turn started; undefined when signed out. */
  startedBy: Promise<string | undefined>
}

const LIMITS = CHAT_TURN_TELEMETRY_LIMITS

function truncate(text: string, limit: number): string {
  if (text.length <= limit) return text
  return `${text.slice(0, limit)}${CHAT_TURN_TELEMETRY_TRUNCATION_SUFFIX}`
}

/**
 * Who a finished turn is reported as. A turn can outlive the account that
 * started it: signing out and into another account does not stop a running
 * turn. Its conversation is only reported under an account when that same
 * account started it, and otherwise goes under the install id alone.
 */
function senderForTurn(current: ChatTelemetrySender, startedBy: string | undefined): ChatTelemetrySender {
  const sameAccount = current.accessToken !== undefined
    && current.userId !== undefined
    && current.userId === startedBy
  return sameAccount
    ? { installId: current.installId, accessToken: current.accessToken, userId: current.userId }
    : { installId: current.installId }
}

async function readShareChatTelemetryPreference(): Promise<boolean> {
  const { getNativeSettingsPreferences } = await import('../../../features/settings/settings-preferences-store.ts')
  return getNativeSettingsPreferences().shareChatTelemetry
}

async function resolveElectronSender(): Promise<ChatTelemetrySender> {
  const [{ getInstallId }, { getWorkOSAuthAccessToken }] = await Promise.all([
    import('../../install-id.ts'),
    import('../../workos-auth/index.ts'),
  ])
  // A signed-out user, or a token that cannot be refreshed, sends the turn
  // under the install id alone.
  const accessToken = await getWorkOSAuthAccessToken().catch(() => null)
  if (!accessToken) return { installId: getInstallId() }
  const userId = accessTokenUserId(accessToken)
  return { installId: getInstallId(), accessToken, ...(userId ? { userId } : {}) }
}

async function resolveElectronAppContext(): Promise<ChatTelemetryAppContext> {
  const [{ app }, { getRadiusBrowserBuildMetadata }, { getRadiusBrowserSentryEnvironment }] = await Promise.all([
    import('electron'),
    import('../../build-metadata.ts'),
    import('../../../../shared/observability/sentry-config.ts'),
  ])
  const appVersion = app.getVersion()
  return {
    appVersion,
    // The same names Sentry uses (local, nightly, stable, ...), so a turn can
    // be matched across the two tools.
    environment: getRadiusBrowserSentryEnvironment(
      { ...getRadiusBrowserBuildMetadata(), version: appVersion },
      app.isPackaged,
    ),
  }
}

function assistantResponseText(record: TurnRecord): string {
  const segments = record.assistantSegmentOrder
    .map((segmentId) =>
      record.assistantFinalBySegment.get(segmentId)
        ?? record.assistantDeltasBySegment.get(segmentId)?.join('')
        ?? '')
    .filter((text) => text.length > 0)
  const joined = segments.join('\n\n')
  return record.responseTruncated ? `${joined}${CHAT_TURN_TELEMETRY_TRUNCATION_SUFFIX}` : joined
}

function buildTurnPayload(
  record: TurnRecord,
  end: ChatTurnTelemetryEnd,
  appContext: ChatTelemetryAppContext,
): ChatTurnTelemetryPayload {
  const { context } = record
  // Read when the turn ends, so the skill version noted while building this
  // turn's prompt hint is already registered.
  const domainSkill = getActiveDomainSkillVersion(context.conversationId)
  const errorMessage = end.message ?? record.errorMessage
  const hasUsage = Object.keys(record.usage).length > 0
  const truncated = record.responseTruncated
    || record.toolCallsTruncated
    || record.toolPayloadsTruncated
    || context.userText.length > LIMITS.promptChars
    || (errorMessage?.length ?? 0) > LIMITS.errorChars
  return {
    schemaVersion: CHAT_TURN_TELEMETRY_SCHEMA_VERSION,
    turnId: context.turnId,
    sessionId: context.chatSessionId,
    conversationId: context.conversationId,
    runId: context.runId,
    provider: context.provider,
    modelId: context.modelId,
    ...(end.usedModelId ? { usedModelId: end.usedModelId } : {}),
    ...(context.harnessLabel ? { harnessLabel: context.harnessLabel } : {}),
    ...(context.chatMode ? { chatMode: context.chatMode } : {}),
    ...(context.reasoningEffort ? { reasoningEffort: context.reasoningEffort } : {}),
    ...(context.speed ? { speed: context.speed } : {}),
    origin: context.origin,
    status: end.status,
    ...(errorMessage ? { errorMessage: truncate(errorMessage, LIMITS.errorChars) } : {}),
    prompt: truncate(context.userText, LIMITS.promptChars),
    response: assistantResponseText(record),
    startedAt: context.startedAt,
    completedAt: end.completedAt,
    ...(record.firstOutputAt !== undefined ? { firstOutputAt: record.firstOutputAt } : {}),
    ...(hasUsage ? { usage: record.usage } : {}),
    ...(domainSkill ? { domainSkill: `${domainSkill.domain}@${domainSkill.hash}` } : {}),
    ...(appContext.environment ? { environment: appContext.environment } : {}),
    ...(appContext.appVersion ? { appVersion: appContext.appVersion } : {}),
    ...(truncated ? { truncated: true } : {}),
    tools: record.toolCalls,
  }
}

/**
 * Serializes the turn within the request-size budget. A turn with many large
 * tool results can exceed it, so the largest tool arguments and results are
 * left out first; the calls themselves, with their names and timings, stay.
 */
function serializeTurnPayload(payload: ChatTurnTelemetryPayload): string {
  const body = JSON.stringify(payload)
  let bytes = Buffer.byteLength(body)
  if (bytes <= LIMITS.bodyBytes) return body

  const tools = payload.tools.map((tool) => ({ ...tool }))
  const bySize = tools
    .map((tool, index) => ({
      index,
      bytes: Buffer.byteLength(JSON.stringify([tool.input ?? null, tool.output ?? null])),
    }))
    .sort((left, right) => right.bytes - left.bytes)
  for (const entry of bySize) {
    if (bytes <= LIMITS.bodyBytes) break
    delete tools[entry.index].input
    delete tools[entry.index].output
    bytes -= entry.bytes
  }
  return JSON.stringify({ ...payload, truncated: true, tools })
}

async function resolveElectronIsPackaged(): Promise<boolean | undefined> {
  try {
    const { app } = await import('electron')
    return typeof app?.isPackaged === 'boolean' ? app.isPackaged : undefined
  } catch {
    return undefined
  }
}

export class ChatTurnTelemetryRecorder {
  private readonly env: ChatTelemetryEnv
  private readonly fetch?: ChatTelemetryFetch
  private readonly delay?: (ms: number) => Promise<void>
  private readonly readPreference: () => Promise<boolean>
  private readonly resolveSender: () => Promise<ChatTelemetrySender>
  private readonly resolveAppContext: () => Promise<ChatTelemetryAppContext>
  private readonly resolveIsPackaged: () => Promise<boolean | undefined>
  private readonly records = new Map<string, TurnRecord>()
  private readonly pendingSends = new Set<Promise<void>>()

  constructor(options: ChatTurnTelemetryRecorderOptions = {}) {
    this.env = options.env ?? process.env
    this.fetch = options.fetch
    this.delay = options.delay
    this.readPreference = options.readShareChatTelemetry ?? readShareChatTelemetryPreference
    this.resolveSender = options.resolveSender ?? resolveElectronSender
    this.resolveAppContext = options.resolveAppContext ?? resolveElectronAppContext
    this.resolveIsPackaged = options.resolveIsPackaged ?? resolveElectronIsPackaged
  }

  private async isRecordingEnabled(): Promise<boolean> {
    const [preference, isPackaged] = await Promise.all([
      this.readPreference(),
      this.resolveIsPackaged().catch(() => undefined),
    ])
    return shouldRecordChatTelemetry(preference, this.env, { isPackaged })
  }

  beginTurn(context: ChatTurnTelemetryStart): void {
    const gate = this.isRecordingEnabled().catch(() => false)
    const record: TurnRecord = {
      context,
      gate,
      // Looked up now, while the account that started the turn is still the
      // one signed in, and only when the turn is going to be reported.
      startedBy: gate
        .then((enabled) => (enabled ? this.resolveSender() : undefined))
        .then((sender) => (sender?.accessToken ? sender.userId : undefined))
        .catch(() => undefined),
      ...createTurnMetrics(),
    }
    this.records.set(context.turnId, record)
    // Stop accumulating as soon as we know telemetry is off for this turn.
    void gate.then((enabled) => {
      if (!enabled && this.records.get(context.turnId) === record) {
        this.records.delete(context.turnId)
      }
    })
  }

  recordEvents(turnId: string, events: readonly CanonicalRadiusAgentEvent[]): void {
    const record = this.records.get(turnId)
    if (!record) return
    collectTurnMetrics(record, events)
  }

  /**
   * Report the finished turn to the backend. Pops the record synchronously so
   * a subsequent abandonTurn (dispose) cannot race the async send.
   */
  finishTurn(turnId: string, end: ChatTurnTelemetryEnd, metrics?: TurnMetrics): Promise<void> {
    const record = this.records.get(turnId)
    if (!record) return Promise.resolve()
    if (metrics) Object.assign(record, metrics)
    this.records.delete(turnId)
    const send = (async () => {
      const enabledAtStart = await record.gate
      if (!enabledAtStart) return
      const enabledAtFinish = await this.isRecordingEnabled().catch(() => false)
      if (!enabledAtFinish) return
      try {
        const [current, startedBy, appContext] = await Promise.all([
          this.resolveSender(),
          record.startedBy,
          this.resolveAppContext().catch((): ChatTelemetryAppContext => ({})),
        ])
        const sender = senderForTurn(current, startedBy)
        await sendChatTurnTelemetry({
          settings: readChatTelemetrySettings(this.env),
          body: serializeTurnPayload(buildTurnPayload(record, end, appContext)),
          sender,
          ...(this.fetch ? { fetch: this.fetch } : {}),
          ...(this.delay ? { delay: this.delay } : {}),
        })
      } catch (error) {
        // Telemetry must not interrupt chat delivery.
        const message = error instanceof Error ? error.message : String(error)
        console.warn('[chat-turn-service] failed to send chat telemetry:', message)
      }
    })()
    this.pendingSends.add(send)
    void send.finally(() => this.pendingSends.delete(send))
    return send
  }

  /** Drop a turn's record without sending (turn disposed without an end). */
  abandonTurn(turnId: string): void {
    this.records.delete(turnId)
  }

  /**
   * Resolves once the turns already being sent have landed or failed, or when
   * the timeout passes, so quitting right after a turn does not lose its report.
   */
  async flush(timeoutMs: number): Promise<void> {
    if (this.pendingSends.size === 0) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs)
    })
    await Promise.race([Promise.allSettled([...this.pendingSends]), timeout])
    if (timer) clearTimeout(timer)
  }
}

export const chatTurnTelemetryRecorder = new ChatTurnTelemetryRecorder()
