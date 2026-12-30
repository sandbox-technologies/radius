import type {
  SDKAssistantMessage,
  SDKMessage,
  SDKToolUseMessage,
  SDKUsageMessage,
  InteractionUpdate,
  TokenUsage,
} from '@cursor/sdk'
import type {
  AgentPlanProposal,
  ToolKind,
  ToolMetadata,
  ToolProtocol,
} from '@inspector/chat-core'
import type { RuntimeAgentCanonicalEventInput } from '@main/lib/agent-runtime/extensions/types.ts'

import * as chatCore from '@inspector/chat-core'
import * as canonicalEvents from '@inspector/chat-core/agent/canonical-radius-events'
import { unwrapModuleNamespace } from '../module-interop.ts'

const { filePatchFromPayload, fileDelta } = unwrapModuleNamespace(canonicalEvents) as typeof canonicalEvents
const { truncateLabel } = unwrapModuleNamespace(chatCore) as typeof chatCore
const CURSOR_EVENT_SOURCE = 'cursor' as const

type CursorToolCall = {
  type?: string
  args?: unknown
  result?: unknown
}

type CursorToolResult = {
  status?: string
  value?: unknown
  error?: unknown
}

function recordField(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function stringField(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function numberField(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function compactJson(value: unknown): string {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

function asArgsRecord(value: unknown): Record<string, unknown> {
  return recordField(value) ?? {}
}

function cursorToolCallFromUpdate(update: InteractionUpdate): CursorToolCall | null {
  if (
    update.type !== 'tool-call-started' &&
    update.type !== 'tool-call-completed' &&
    update.type !== 'partial-tool-call'
  ) {
    return null
  }
  const record = recordField(update)
  return recordField(record?.toolCall) as CursorToolCall | undefined ?? null
}

function cursorToolCallFromMessage(message: SDKToolUseMessage): CursorToolCall {
  return {
    type: message.name,
    args: message.args,
    result: message.result,
  }
}

function toolType(toolCall: CursorToolCall | null | undefined, fallback = 'tool'): string {
  return stringField(toolCall?.type) || fallback
}

/**
 * Cursor's subagent tool call (SDK `type: "task"`) rides a dedicated
 * canonical identity so chat-ui renders it as the shared one-line subagent
 * row (like Claude Code's `Agent`) instead of the legacy `task` row.
 */
const CURSOR_SUBAGENT_TOOL_NAME = 'CursorAgent'

function canonicalToolName(type: string): string {
  return type === 'task' ? CURSOR_SUBAGENT_TOOL_NAME : type
}

function cursorToolResult(toolCall: CursorToolCall | null | undefined): CursorToolResult | undefined {
  const result = recordField(toolCall?.result)
  return result as CursorToolResult | undefined
}

function commandFromShellArgs(args: Record<string, unknown>): string | undefined {
  return stringField(args.command) || undefined
}

function mcpInfo(args: Record<string, unknown>, toolName: string): ToolMetadata['mcp'] | undefined {
  const providerIdentifier = stringField(args.providerIdentifier)
  const mcpToolName = stringField(args.toolName)
  if (!providerIdentifier && !mcpToolName) return undefined
  return {
    serverId: providerIdentifier || 'MCP',
    toolName: mcpToolName || toolName,
  }
}

function toolKindForType(type: string): ToolKind {
  switch (type) {
    case 'grep':
      return 'grep'
    case 'read':
    case 'readLints':
      return 'read'
    case 'edit':
      return 'edit'
    case 'write':
      return 'write'
    case 'ls':
      return 'ls'
    case 'shell':
      return 'terminal'
    case 'glob':
    case 'semSearch':
      return 'search'
    case 'createPlan':
      return 'plan'
    case 'updateTodos':
      return 'todos'
    case 'task':
      return 'subagent'
    default:
      return type.startsWith('browser_') || type.includes('browser') || type.startsWith('figma_')
        ? 'browser'
        : 'unknown'
  }
}

function toolProtocolForType(type: string): ToolProtocol {
  if (type === 'shell') return 'bash'
  if (type === 'mcp') return 'mcp'
  if (type.startsWith('browser_') || type.includes('browser') || type.startsWith('figma_')) return 'web'
  return 'native'
}

function toolMetadata(toolCall: CursorToolCall | null | undefined, fallbackName = 'tool'): ToolMetadata {
  const type = toolType(toolCall, fallbackName)
  const args = asArgsRecord(toolCall?.args)
  const kind = toolKindForType(type)
  const protocol = toolProtocolForType(type)
  return {
    kind,
    protocol,
    isExploreLike: kind === 'read' || kind === 'ls' || kind === 'grep' || kind === 'search' || kind === 'browser' || protocol === 'mcp',
    // Subagent rows anchor in creation order instead of floating like live
    // spinners (same contract as Claude Code's task-backed rows) — otherwise
    // the first task to finish jumps above the ones still running.
    ...(type === 'task' ? { background: true } : {}),
    ...(protocol === 'bash' ? { command: commandFromShellArgs(args) } : {}),
    ...(protocol === 'mcp' ? { mcp: mcpInfo(args, type) } : {}),
    ...(protocol === 'web' ? { browser: { action: type } } : {}),
  }
}

function basenameFromPath(value: string): string {
  // The model sometimes passes shell-quoted paths ('"/tmp/dir"'); strip the
  // quotes or the label keeps a dangling one (`Listing some-dir"`).
  const cleaned = value.trim().replace(/^["']+|["']+$/g, '')
  return cleaned.split('/').filter(Boolean).pop() || cleaned || value
}

function toolLabel(toolCall: CursorToolCall | null | undefined, completed: boolean, fallbackName = 'tool'): string {
  const type = toolType(toolCall, fallbackName)
  const args = asArgsRecord(toolCall?.args)
  switch (type) {
    case 'shell': {
      const command = commandFromShellArgs(args)
      return command
        ? `${completed ? 'Ran' : 'Running'} ${truncateLabel(command, 72, '...')}`
        : completed ? 'Ran command' : 'Running command'
    }
    case 'read': {
      const path = stringField(args.path)
      return path ? `${completed ? 'Read' : 'Reading'} ${basenameFromPath(path)}` : completed ? 'Read file' : 'Reading file'
    }
    case 'write': {
      const path = stringField(args.path)
      return path ? `${completed ? 'Wrote' : 'Writing'} ${basenameFromPath(path)}` : completed ? 'Wrote file' : 'Writing file'
    }
    case 'edit': {
      const path = stringField(args.path)
      return path ? `${completed ? 'Edited' : 'Editing'} ${basenameFromPath(path)}` : completed ? 'Edited file' : 'Editing file'
    }
    case 'delete': {
      const path = stringField(args.path)
      return path ? `${completed ? 'Deleted' : 'Deleting'} ${basenameFromPath(path)}` : completed ? 'Deleted file' : 'Deleting file'
    }
    case 'grep': {
      const pattern = stringField(args.pattern)
      return pattern ? `${completed ? 'Searched' : 'Searching'} for "${pattern}"` : completed ? 'Searched files' : 'Searching files'
    }
    case 'glob':
      return completed ? 'Searched files' : 'Searching files'
    case 'ls': {
      const path = stringField(args.path)
      return path ? `${completed ? 'Listed' : 'Listing'} ${basenameFromPath(path)}` : completed ? 'Listed files' : 'Listing files'
    }
    case 'createPlan':
    case 'updateTodos':
      return 'Plan'
    case 'task': {
      const description = stringField(args.description)
      const base = completed ? 'Ran subagent' : 'Running subagent'
      return description ? `${base}: ${description}` : base
    }
    default:
      return type
  }
}

function normalizeToolResult(result: unknown, failed: boolean): unknown {
  if (result && typeof result === 'object') {
    const record = result as Record<string, unknown>
    if ('success' in record || 'error' in record) return result
    if (record.status === 'success' && 'value' in record) return { success: record.value }
    if (record.status === 'error') return { error: record.error ?? record }
  }
  return failed ? { error: result } : { success: result }
}

function toolEvent(args: {
  kind: RuntimeAgentCanonicalEventInput['kind']
  status?: RuntimeAgentCanonicalEventInput['status']
  toolId: string
  toolName: string
  label: string
  tool: ToolMetadata
  args?: Record<string, unknown>
  result?: unknown
  text?: string
  planProposal?: AgentPlanProposal
  raw: unknown
}): RuntimeAgentCanonicalEventInput {
  // Subagent completions must flip the row to past-tense ("Ran subagent: …");
  // ordinary re-emits never touch labels, so the relabel is adapter-vouched.
  const labelAuthoritative =
    args.toolName === CURSOR_SUBAGENT_TOOL_NAME && args.kind === 'tool.completed'
  return {
    kind: args.kind,
    status: args.status,
    parentId: args.toolId,
    source: CURSOR_EVENT_SOURCE,
    payload: {
      toolId: args.toolId,
      toolName: args.toolName,
      label: args.label,
      tool: args.tool,
      kind: args.tool.kind,
      protocol: args.tool.protocol,
      ...(labelAuthoritative ? { labelAuthoritative: true } : {}),
      ...(args.args ? { args: args.args } : {}),
      ...(args.result !== undefined ? { result: args.result } : {}),
      ...(args.text !== undefined ? { text: args.text } : {}),
      ...(args.planProposal ? { planProposal: args.planProposal } : {}),
    },
    raw: args.raw,
  }
}

function filePatchEventsForTool(args: {
  toolId: string
  toolName: string
  toolCall: CursorToolCall
  raw: unknown
}): RuntimeAgentCanonicalEventInput[] {
  const type = toolType(args.toolCall)
  if (type !== 'edit' && type !== 'write' && type !== 'delete') return []
  const toolArgs = asArgsRecord(args.toolCall.args)
  const result = cursorToolResult(args.toolCall)
  const resultValue = recordField(result?.value)
  const path = stringField(resultValue?.path) || stringField(toolArgs.path)
  if (!path) return []
  const patch = stringField(resultValue?.diffString) || undefined
  const file = filePatchFromPayload({
    path,
    kind: type === 'delete' ? 'delete' : type === 'write' ? 'add' : 'modify',
    ...(patch ? { patch } : {}),
    ...(type === 'write' && typeof toolArgs.fileText === 'string' ? { afterFullFileContent: toolArgs.fileText } : {}),
    linesAdded: numberField(resultValue?.linesAdded) ?? (type === 'write' ? stringField(toolArgs.fileText).split('\n').length : 0),
    linesRemoved: numberField(resultValue?.linesRemoved) ?? 0,
  })
  if (!file) return []
  return [{
    kind: 'file.patch.updated',
    status: 'completed',
    parentId: args.toolId,
    source: CURSOR_EVENT_SOURCE,
    payload: {
      toolId: args.toolId,
      toolName: args.toolName,
      file: { ...fileDelta(file), path },
    },
    raw: args.raw,
  }]
}

function textFromAssistantMessage(message: SDKAssistantMessage): string {
  return message.message.content
    .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
    .trim()
}

function usageContextPayload(usage: TokenUsage): Record<string, unknown> {
  return {
    contextSource: 'provider',
    usedTokens: usage.totalTokens,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cachedTokens: usage.cacheReadTokens + usage.cacheWriteTokens,
    ...(typeof usage.reasoningTokens === 'number' ? { reasoningTokens: usage.reasoningTokens } : {}),
  }
}

function shellOutputText(event: Record<string, unknown>): string {
  return stringField(event.text)
    || stringField(event.data)
    || stringField(event.output)
    || stringField(event.stdout)
    || stringField(event.stderr)
    || compactJson(event)
}

export class CursorCanonicalEventNormalizer {
  private assistantDeltaText = ''
  private assistantTextDeltaSeen = false
  private assistantSegmentIndex = 1
  private reasoningStarted = false
  private reasoningText = ''
  private lastRunningToolId: string | null = null
  private readonly startedToolIds = new Set<string>()
  private readonly completedToolIds = new Set<string>()
  /**
   * Tool calls we've started but never seen complete. @cursor/sdk (1.0.22)
   * omits completion frames for the parent agent's plain tools when the turn
   * also runs subagents, which would leave rows shimmering as `started`
   * forever — the turn-ended handler settles these synthetically.
   */
  private readonly openToolsById = new Map<string, { type: string; args: Record<string, unknown> }>()

  constructor(
    private readonly runId: string,
    private readonly requestId = runId,
  ) {}

  private planProposal(toolId: string): AgentPlanProposal {
    return {
      proposalId: toolId,
      requestId: this.requestId,
      provider: 'cursor',
      interaction: 'after-turn',
      state: 'awaiting-response',
      actions: [
        { id: 'implement', label: 'Build from this plan', intent: 'accept', primary: true },
        { id: 'revise', label: 'Revise the plan', intent: 'revise', requiresGuidance: true },
        { id: 'dismiss', label: 'Dismiss', intent: 'dismiss' },
      ],
    }
  }

  normalizeInteractionUpdate(update: InteractionUpdate): RuntimeAgentCanonicalEventInput[] {
    const raw = {
      __adapter: CURSOR_EVENT_SOURCE,
      inspector_run_id: this.runId,
      update,
    }
    switch (update.type) {
      case 'text-delta':
        if (!update.text) return []
        this.assistantTextDeltaSeen = true
        this.assistantDeltaText += update.text
        return [{
          kind: 'message.delta',
          source: CURSOR_EVENT_SOURCE,
          payload: {
            itemId: this.assistantItemId(),
            text: update.text,
            role: 'assistant',
          },
          raw,
        }]
      case 'thinking-delta':
        return this.reasoningDelta(update.text, raw)
      case 'thinking-completed':
        return this.reasoningCompleted(raw)
      case 'summary-started':
        return this.reasoningStartedEvent(raw)
      case 'summary':
        return this.reasoningDelta(update.summary, raw)
      case 'summary-completed':
        return this.reasoningCompleted(raw)
      case 'tool-call-started':
      case 'partial-tool-call':
        return this.toolStartedFromUpdate(update, raw)
      case 'tool-call-completed':
        return this.toolCompletedFromUpdate(update, raw)
      case 'shell-output-delta': {
        const text = shellOutputText(update.event)
        if (!text) return []
        const toolId = stringField(update.event.callId) || stringField(update.event.toolCallId) || this.lastRunningToolId || `cursor-shell-${this.runId}`
        return [toolEvent({
          kind: 'tool.output.delta',
          status: 'running',
          toolId,
          toolName: 'shell',
          label: 'Running command',
          text,
          tool: {
            kind: 'terminal',
            protocol: 'bash',
            isExploreLike: false,
          },
          raw,
        })]
      }
      case 'turn-ended':
        return [
          ...this.settleOpenTools(raw),
          ...this.completeOpenAssistantMessage(raw),
          ...this.reasoningCompleted(raw),
          ...(update.usage ? [{
            kind: 'context.updated' as const,
            source: CURSOR_EVENT_SOURCE,
            payload: usageContextPayload({
              ...update.usage,
              totalTokens: update.usage.inputTokens + update.usage.outputTokens + update.usage.cacheReadTokens + update.usage.cacheWriteTokens,
            }),
            raw,
          }] : []),
        ]
      default:
        return []
    }
  }

  normalizeStreamMessage(message: SDKMessage): RuntimeAgentCanonicalEventInput[] {
    const raw = {
      __adapter: CURSOR_EVENT_SOURCE,
      inspector_run_id: this.runId,
      message,
    }
    switch (message.type) {
      case 'assistant': {
        if (this.assistantTextDeltaSeen) return []
        const text = textFromAssistantMessage(message)
        return text ? [{
          kind: 'message.completed',
          source: CURSOR_EVENT_SOURCE,
          payload: {
            itemId: this.assistantItemId(),
            text,
            role: 'assistant',
          },
          raw,
        }] : []
      }
      case 'thinking':
        return this.reasoningText ? [] : [
          ...this.reasoningStartedEvent(raw),
          {
            kind: 'reasoning.completed',
            status: 'completed',
            source: CURSOR_EVENT_SOURCE,
            payload: { text: message.text },
            raw,
          },
        ]
      case 'tool_call':
        return this.toolFromStreamMessage(message, raw)
      case 'status':
        if (message.status === 'ERROR' || message.status === 'EXPIRED') {
          return [this.turnError(message.message || `Cursor run ${message.status.toLowerCase()}.`, raw)]
        }
        if (message.status === 'CANCELLED') {
          return [{
            kind: 'system.notice',
            status: 'cancelled',
            source: CURSOR_EVENT_SOURCE,
            payload: {
              level: 'info',
              message: message.message || 'Cursor run cancelled.',
              display: 'status',
            },
            raw,
          }]
        }
        return []
      case 'task':
        return message.text ? [{
          kind: 'system.notice',
          source: CURSOR_EVENT_SOURCE,
          payload: {
            level: 'info',
            message: message.text,
            display: 'status',
            ...(message.status ? { details: { status: message.status } } : {}),
          },
          raw,
        }] : []
      case 'request':
        return [{
          kind: 'system.notice',
          status: 'blocked',
          source: CURSOR_EVENT_SOURCE,
          payload: {
            level: 'warning',
            message: 'Cursor requested interaction that Radius does not support for this harness yet.',
            display: 'notice',
            details: {
              requestId: message.request_id,
            },
          },
          raw,
        }]
      case 'usage':
        return [{
          kind: 'context.updated',
          source: CURSOR_EVENT_SOURCE,
          payload: usageContextPayload((message as SDKUsageMessage).usage),
          raw,
        }]
      default:
        return []
    }
  }

  turnErrorFromMessage(message: string, raw: unknown): RuntimeAgentCanonicalEventInput {
    return this.turnError(message, raw)
  }

  systemNotice(message: string, raw: unknown): RuntimeAgentCanonicalEventInput {
    return {
      kind: 'system.notice',
      source: CURSOR_EVENT_SOURCE,
      payload: {
        level: 'warning',
        message,
        display: 'notice',
      },
      raw,
    }
  }

  private toolStartedFromUpdate(
    update: InteractionUpdate,
    raw: unknown,
  ): RuntimeAgentCanonicalEventInput[] {
    const toolCall = cursorToolCallFromUpdate(update)
    const toolId = stringField(recordField(update)?.callId) || `cursor-tool-${Date.now()}`
    if (!toolCall || this.startedToolIds.has(toolId) || this.completedToolIds.has(toolId)) return []
    this.startedToolIds.add(toolId)
    this.lastRunningToolId = toolId
    const type = toolType(toolCall)
    this.openToolsById.set(toolId, { type, args: asArgsRecord(toolCall.args) })
    return [
      ...this.completeAssistantBeforeTool(raw),
      toolEvent({
        kind: 'tool.started',
        status: 'running',
        toolId,
        toolName: canonicalToolName(type),
        label: toolLabel(toolCall, false, type),
        args: asArgsRecord(toolCall.args),
        tool: toolMetadata(toolCall, type),
        raw,
      }),
    ]
  }

  private toolCompletedFromUpdate(
    update: InteractionUpdate,
    raw: unknown,
  ): RuntimeAgentCanonicalEventInput[] {
    const toolCall = cursorToolCallFromUpdate(update)
    const toolId = stringField(recordField(update)?.callId) || `cursor-tool-${Date.now()}`
    if (!toolCall || this.completedToolIds.has(toolId)) return []
    this.completedToolIds.add(toolId)
    this.openToolsById.delete(toolId)
    if (this.lastRunningToolId === toolId) this.lastRunningToolId = null
    const type = toolType(toolCall)
    const result = cursorToolResult(toolCall)
    const failed = result?.status === 'error'
    const event = toolEvent({
      kind: 'tool.completed',
      status: failed ? 'failed' : 'completed',
      toolId,
      toolName: canonicalToolName(type),
      label: toolLabel(toolCall, true, type),
      args: asArgsRecord(toolCall.args),
      result: normalizeToolResult(toolCall.result, failed),
      ...(type === 'createPlan' && !failed ? { planProposal: this.planProposal(toolId) } : {}),
      tool: toolMetadata(toolCall, type),
      raw,
    })
    return [
      ...(this.startedToolIds.has(toolId) ? [] : this.completeAssistantBeforeTool(raw)),
      event,
      ...filePatchEventsForTool({ toolId, toolName: type, toolCall, raw }),
    ]
  }

  private toolFromStreamMessage(
    message: SDKToolUseMessage,
    raw: unknown,
  ): RuntimeAgentCanonicalEventInput[] {
    const toolCall = cursorToolCallFromMessage(message)
    const toolId = message.call_id || `cursor-tool-${Date.now()}`
    if (message.status === 'running') {
      if (this.startedToolIds.has(toolId) || this.completedToolIds.has(toolId)) return []
      this.startedToolIds.add(toolId)
      this.lastRunningToolId = toolId
      this.openToolsById.set(toolId, { type: message.name, args: asArgsRecord(message.args) })
      return [toolEvent({
        kind: 'tool.started',
        status: 'running',
        toolId,
        toolName: canonicalToolName(message.name),
        label: toolLabel(toolCall, false, message.name),
        args: asArgsRecord(message.args),
        tool: toolMetadata(toolCall, message.name),
        raw,
      })]
    }
    if (this.completedToolIds.has(toolId)) return []
    this.completedToolIds.add(toolId)
    this.openToolsById.delete(toolId)
    const failed = message.status === 'error'
    const event = toolEvent({
      kind: 'tool.completed',
      status: failed ? 'failed' : 'completed',
      toolId,
      toolName: canonicalToolName(message.name),
      label: toolLabel(toolCall, true, message.name),
      args: asArgsRecord(message.args),
      result: normalizeToolResult(message.result, failed),
      tool: toolMetadata(toolCall, message.name),
      raw,
    })
    return [event, ...filePatchEventsForTool({ toolId, toolName: message.name, toolCall, raw })]
  }

  /**
   * Synthetic completions for tools the SDK never closed: emitted at
   * turn-ended so rows settle (past-tense label, declared kind/command
   * preserved) instead of shimmering as `started` after the turn is over.
   * No result payload is fabricated — the SDK gave no outcome signal, so
   * the journal records none and the row completes with whatever streamed.
   * File tools still funnel through filePatchEventsForTool (path and, for
   * writes, full content live in the args) so Last-turn diffs don't drop
   * an edit whose completion frame never arrived.
   */
  private settleOpenTools(raw: unknown): RuntimeAgentCanonicalEventInput[] {
    if (this.openToolsById.size === 0) return []
    const events: RuntimeAgentCanonicalEventInput[] = []
    for (const [toolId, open] of this.openToolsById) {
      if (this.completedToolIds.has(toolId)) continue
      this.completedToolIds.add(toolId)
      const pseudoCall: CursorToolCall = { type: open.type, args: open.args }
      events.push(
        toolEvent({
          kind: 'tool.completed',
          status: 'completed',
          toolId,
          toolName: canonicalToolName(open.type),
          label: toolLabel(pseudoCall, true, open.type),
          args: open.args,
          tool: toolMetadata(pseudoCall, open.type),
          raw,
        }),
        ...filePatchEventsForTool({ toolId, toolName: open.type, toolCall: pseudoCall, raw }),
      )
    }
    this.openToolsById.clear()
    this.lastRunningToolId = null
    return events
  }

  private reasoningStartedEvent(raw: unknown): RuntimeAgentCanonicalEventInput[] {
    if (this.reasoningStarted) return []
    this.reasoningStarted = true
    return [{
      kind: 'reasoning.started',
      status: 'running',
      source: CURSOR_EVENT_SOURCE,
      payload: { text: '' },
      raw,
    }]
  }

  private reasoningDelta(text: string, raw: unknown): RuntimeAgentCanonicalEventInput[] {
    if (!text) return []
    this.reasoningText += text
    return [
      ...this.reasoningStartedEvent(raw),
      {
        kind: 'reasoning.delta',
        status: 'running',
        source: CURSOR_EVENT_SOURCE,
        payload: { text },
        raw,
      },
    ]
  }

  private reasoningCompleted(raw: unknown): RuntimeAgentCanonicalEventInput[] {
    if (!this.reasoningStarted) return []
    this.reasoningStarted = false
    const text = this.reasoningText
    this.reasoningText = ''
    return [{
      kind: 'reasoning.completed',
      status: 'completed',
      source: CURSOR_EVENT_SOURCE,
      payload: { text },
      raw,
    }]
  }

  private completeOpenAssistantMessage(raw: unknown): RuntimeAgentCanonicalEventInput[] {
    const text = this.assistantDeltaText
    if (!text) return []
    this.assistantDeltaText = ''
    return [{
      kind: 'message.completed',
      status: 'completed',
      source: CURSOR_EVENT_SOURCE,
      payload: {
        itemId: this.assistantItemId(),
        text,
        role: 'assistant',
      },
      raw,
    }]
  }

  private completeAssistantBeforeTool(raw: unknown): RuntimeAgentCanonicalEventInput[] {
    const events = this.completeOpenAssistantMessage(raw)
    if (events.length > 0) {
      this.assistantSegmentIndex += 1
    }
    return events
  }

  private assistantItemId(): string {
    return `${this.runId}:assistant-message-${this.assistantSegmentIndex}`
  }

  private turnError(message: string, raw: unknown): RuntimeAgentCanonicalEventInput {
    return {
      kind: 'turn.error',
      status: 'failed',
      source: CURSOR_EVENT_SOURCE,
      payload: { message },
      raw,
    }
  }
}
