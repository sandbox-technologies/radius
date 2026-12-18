import { randomUUID } from 'node:crypto'
import type {
  AgentQuestion,
  AgentPermissionDecisionOption,
} from '@inspector/chat-core'
import {
  awaitPermissionDecision,
  type PermissionDecisionId,
} from '@main/lib/agent-runtime/permission-router'
import {
  agentQuestionAnswerKey,
  buildQuestionPermissionRequest,
  mapQuestionReply,
  QUESTION_PROMPT_DECISIONS,
} from '@main/lib/agent-runtime/user-questions.ts'
import type { CodexCanonicalEventNormalizer } from './codex-canonical-events'
import type { CodexBridgeChatSink } from './codex-bridge-runner'
import type { RuntimeAgentCanonicalEventInput } from '../agent-runtime/extensions/types'

const CODEX_PERMISSION_DECISIONS: AgentPermissionDecisionOption[] = [
  { id: 'allow_once', label: 'Allow once' },
  { id: 'allow_always', label: 'Always allow' },
  { id: 'deny', label: 'Deny' },
]

export function emitCanonicalEvents(
  sink: CodexBridgeChatSink,
  events: RuntimeAgentCanonicalEventInput[],
  modelId: string,
): void {
  if (events.length === 0) return
  sink.emitCanonicalEvents?.(events, modelId)
}

export function recordFromUnknown(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

export function stringFromUnknown(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function permissionIdForCodexRequest(method: string, params: Record<string, unknown>): string {
  const approvalId = typeof params.approvalId === 'string' ? params.approvalId : ''
  const itemId = typeof params.itemId === 'string' ? params.itemId : ''
  return approvalId || itemId || `${method}:${randomUUID()}`
}

function commandDecision(
  decision: PermissionDecisionId,
  params: Record<string, unknown>,
): string {
  if (decision === 'deny') return 'decline'
  if (decision === 'allow_always') {
    const available = Array.isArray(params.availableDecisions) ? params.availableDecisions : []
    if (available.includes('acceptForSession')) return 'acceptForSession'
  }
  return 'accept'
}

function fileDecision(decision: PermissionDecisionId): string {
  if (decision === 'deny') return 'decline'
  return decision === 'allow_always' ? 'acceptForSession' : 'accept'
}

function permissionSummary(method: string, params: Record<string, unknown>): string {
  if (method === 'item/commandExecution/requestApproval') {
    const command = typeof params.command === 'string' && params.command.trim()
      ? params.command.trim()
      : 'command'
    return `Run ${command}`
  }
  if (method === 'item/fileChange/requestApproval') {
    const grantRoot = typeof params.grantRoot === 'string' ? params.grantRoot : undefined
    return grantRoot ? `Allow file changes under ${grantRoot}` : 'Allow file changes'
  }
  return 'Allow additional permissions'
}

interface CodexUserInputQuestion {
  id: string
  question: AgentQuestion
}

function parseCodexUserInputQuestions(params: Record<string, unknown>): CodexUserInputQuestion[] | null {
  if (!Array.isArray(params.questions) || params.questions.length === 0) return null
  const parsed: CodexUserInputQuestion[] = []
  for (const value of params.questions) {
    const entry = recordFromUnknown(value)
    if (!entry) return null
    const id = stringFromUnknown(entry.id)
    const text = stringFromUnknown(entry.question)
    const header = stringFromUnknown(entry.header)
    if (!id || !text || !header) return null
    const rawOptions = entry.options == null ? [] : entry.options
    if (!Array.isArray(rawOptions)) return null
    const options = rawOptions.map((option) => {
      const record = recordFromUnknown(option)
      const label = stringFromUnknown(record?.label)
      if (!record || !label) return null
      return {
        label,
        description: typeof record.description === 'string' ? record.description : undefined,
      }
    })
    if (options.some((option) => option === null)) return null
    parsed.push({
      id,
      question: {
        question: text,
        answerKey: id,
        header,
        options: options as AgentQuestion['options'],
        ...(entry.isSecret === true ? { isSecret: true } : {}),
      },
    })
  }
  return parsed
}

function codexUserInputTimeoutMs(params: Record<string, unknown>): number | undefined {
  const value = params.autoResolutionMs
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.min(Math.floor(value), 2_147_483_647)
    : undefined
}

export async function handleCodexUserInputRequest(args: {
  params: Record<string, unknown>
  requestId: string
  modelId: string
  sink: CodexBridgeChatSink
  normalizer: CodexCanonicalEventNormalizer
}): Promise<{ answers: Record<string, { answers: string[] }> }> {
  const parsed = parseCodexUserInputQuestions(args.params)
  if (!parsed) {
    emitCanonicalEvents(args.sink, [args.normalizer.systemNotice(
      'Codex sent a structured user-input prompt that Radius could not parse.',
      { __adapter: 'codex-bridge', method: 'item/tool/requestUserInput', params: args.params },
    )], args.modelId)
    return { answers: {} }
  }
  const permissionId = permissionIdForCodexRequest('item/tool/requestUserInput', args.params)
  const itemId = stringFromUnknown(args.params.itemId) ?? permissionId
  const questions = parsed.map((entry) => entry.question)
  const request = buildQuestionPermissionRequest({
    permissionId,
    requestId: args.requestId,
    provider: 'codex',
    questions,
  })
  emitCanonicalEvents(args.sink, [args.normalizer.permissionRequested({
    method: 'item/tool/requestUserInput',
    params: args.params,
    request,
    toolId: itemId,
  })], args.modelId)

  const result = await awaitPermissionDecision({
    requestId: args.requestId,
    permissionId,
    decisions: QUESTION_PROMPT_DECISIONS,
    timeoutMs: codexUserInputTimeoutMs(args.params),
  })
  if (result.timedOut) {
    emitCanonicalEvents(args.sink, [args.normalizer.permissionExpired({
      request,
      toolId: itemId,
    })], args.modelId)
  }
  const outcome = mapQuestionReply(result, questions)
  if (outcome.type !== 'answered') return { answers: {} }
  const answers: Record<string, { answers: string[] }> = {}
  for (const entry of parsed) {
    const answer = outcome.answers[agentQuestionAnswerKey(entry.question)]
    if (typeof answer === 'string' && answer.trim()) {
      answers[entry.id] = { answers: [answer.trim()] }
    }
  }
  return { answers }
}

export async function handleApprovalRequest(args: {
  method: string
  params: Record<string, unknown>
  requestId: string
  modelId: string
  sink: CodexBridgeChatSink
  normalizer: CodexCanonicalEventNormalizer
}): Promise<unknown> {
  const permissionId = permissionIdForCodexRequest(args.method, args.params)
  const itemId = typeof args.params.itemId === 'string' && args.params.itemId.trim()
    ? args.params.itemId
    : permissionId
  const request = {
    permissionId,
    requestId: args.requestId,
    provider: 'codex' as const,
    summary: permissionSummary(args.method, args.params),
    details: {
      command: typeof args.params.command === 'string' ? args.params.command : undefined,
      cwd: typeof args.params.cwd === 'string' ? args.params.cwd : undefined,
      reason: typeof args.params.reason === 'string' ? args.params.reason : undefined,
      files: typeof args.params.grantRoot === 'string' ? [args.params.grantRoot] : undefined,
    },
    decisions: CODEX_PERMISSION_DECISIONS,
  }
  emitCanonicalEvents(args.sink, [args.normalizer.permissionRequested({
    method: args.method,
    params: args.params,
    request,
    toolId: itemId,
  })], args.modelId)

  const result = await awaitPermissionDecision({
    requestId: args.requestId,
    permissionId,
    decisions: CODEX_PERMISSION_DECISIONS,
  })

  if (args.method === 'item/commandExecution/requestApproval') {
    return { decision: commandDecision(result.decision, args.params) }
  }
  if (args.method === 'item/fileChange/requestApproval') {
    return { decision: fileDecision(result.decision) }
  }
  if (result.decision === 'deny') {
    return { permissions: {}, scope: 'turn' }
  }
  return {
    permissions: args.params.permissions && typeof args.params.permissions === 'object'
      ? args.params.permissions
      : {},
    scope: result.decision === 'allow_always' ? 'session' : 'turn',
  }
}
