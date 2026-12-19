import type { ChatMessageLike } from '@inspector/contracts'
import {
  BaseAgentAdapter,
  buildMcpToolMetadata,
  countDiffLines,
  resolveMcpToolIdentity,
} from '@inspector/chat-core'
import type {
  AgentAdapterMeta,
  AgentAssistantEvent,
  AgentEvent,
  AgentErrorEvent,
  AgentLogEvent,
  AgentContextEvent,
  AgentResultEvent,
  AgentThinkingEvent,
  AgentToolCallEvent,
  ToolKind,
} from '@inspector/chat-core'
import { createLogger } from '@inspector/logger'

const log = createLogger('codex-adapter')

type CodexNotification = {
  __adapter?: string
  method?: string
  params?: Record<string, unknown>
  inspector_run_id?: string
}

type CodexItem = {
  id?: string
  type?: string
  text?: string
  summary?: string[]
  status?: string
  command?: string
  cwd?: string
  changes?: CodexFileChange[]
  error?: { message?: string }
  result?: unknown
  // v0.116+ fields
  aggregated_output?: string
  exit_code?: number
  query?: string
}

type CodexFileChangeKind = string | { type?: string }
type CodexFileChange = { path?: string; kind?: CodexFileChangeKind; diff?: string }

const CODEX_ADAPTER_ID = 'codex' as const

const CODEX_TOOL_LABELS: Record<string, string> = {
  CodexCommandExec: 'Running command',
  CodexApplyPatch: 'Applying patch',
  CodexWebSearch: 'Searching web',
}

/**
 * Parse a command string and generate a human-readable label
 */
function getCommandLabel(command?: string): string {
  if (!command) return 'Running command'

  // Extract the actual command from shell wrappers like `/bin/zsh -lc "..."`
  let cmd = command
  const shellMatch = command.match(/(?:bash|zsh|sh)\s+(?:-\w+\s+)*["'](.+)["']$/s)
  if (shellMatch) {
    cmd = shellMatch[1]
  }

  // Handle chained commands (cd ... && actual_command) - get the last meaningful command
  // Split on && and take the last non-cd command
  const chainedParts = cmd.split(/\s*&&\s*/)
  if (chainedParts.length > 1) {
    // Find the last command that isn't just a `cd`
    for (let i = chainedParts.length - 1; i >= 0; i--) {
      const part = chainedParts[i].trim()
      if (!part.startsWith('cd ')) {
        cmd = part
        break
      }
    }
  }

  // File reading patterns
  // nl -ba file | sed -n 'start,endp' -> Read file:start-end
  const nlSedMatch = cmd.match(/nl\s+(?:-\w+\s+)*([^\s|]+)\s*\|\s*sed\s+-n\s+['"]?(\d+),(\d+)p['"]?/)
  if (nlSedMatch) {
    const file = nlSedMatch[1].split('/').pop() || nlSedMatch[1]
    return `Read ${file}:${nlSedMatch[2]}-${nlSedMatch[3]}`
  }

  // cat file -> Read file
  const catMatch = cmd.match(/^cat\s+(?:-\w+\s+)*["']?([^"'\s|>]+)["']?/)
  if (catMatch) {
    const file = catMatch[1].split('/').pop() || catMatch[1]
    return `Read ${file}`
  }

  // head/tail -n N file -> Read first/last N lines of file
  const headTailMatch = cmd.match(/^(head|tail)\s+(?:-n\s*)?(\d+)\s+["']?([^"'\s|>]+)["']?/)
  if (headTailMatch) {
    const file = headTailMatch[3].split('/').pop() || headTailMatch[3]
    const direction = headTailMatch[1] === 'head' ? 'first' : 'last'
    return `Read ${direction} ${headTailMatch[2]} lines of ${file}`
  }

  // sed -n 'start,endp' file -> Read file:start-end
  const sedMatch = cmd.match(/sed\s+-n\s+['"]?(\d+),(\d+)p['"]?\s+["']?([^"'\s|>]+)["']?/)
  if (sedMatch) {
    const file = sedMatch[3].split('/').pop() || sedMatch[3]
    return `Read ${file}:${sedMatch[1]}-${sedMatch[2]}`
  }

  // ls commands
  if (cmd.match(/^ls(?:\s|$)/)) {
    return 'Listed files'
  }

  // grep/rg commands - match anywhere in command (handles pipes too)
  const grepMatch = cmd.match(/(?:grep|rg)\s+(?:[^\s]*\s+)*["']([^"']+)["']/)
  if (grepMatch) {
    const pattern = grepMatch[1]
    return `Searched for "${pattern.slice(0, 20)}${pattern.length > 20 ? '...' : ''}"`
  }
  // Also handle unquoted patterns: rg -n pattern
  const grepUnquotedMatch = cmd.match(/(?:grep|rg)\s+(?:-\w+\s+)*([^\s"'-][^\s]*)(?:\s|$)/)
  if (grepUnquotedMatch && !grepUnquotedMatch[1].startsWith('-')) {
    const pattern = grepUnquotedMatch[1]
    return `Searched for "${pattern.slice(0, 20)}${pattern.length > 20 ? '...' : ''}"`
  }

  // find commands
  if (cmd.match(/^find(?:\s|$)/)) {
    return 'Found files'
  }

  // npm/yarn/pnpm commands
  const npmMatch = cmd.match(/(?:npm|yarn|pnpm)\s+(\w+)/)
  if (npmMatch) {
    return `Ran npm ${npmMatch[1]}`
  }

  // git commands
  const gitMatch = cmd.match(/git\s+(\w+)/)
  if (gitMatch) {
    return `Ran git ${gitMatch[1]}`
  }

  // Default: truncate long commands
  const truncated = cmd.length > 40 ? cmd.slice(0, 37) + '...' : cmd
  return `Ran ${truncated}`
}

function stringField(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function summarizeDiff(diff?: string): { additions: number; deletions: number } {
  if (!diff) return { additions: 0, deletions: 0 }
  const { added, removed } = countDiffLines(diff)
  return { additions: added, deletions: removed }
}

function isUnifiedPatch(diff?: string): boolean {
  return Boolean(diff?.trim() && /(^diff --git)|(^--- )|(^@@ )/m.test(diff))
}

function countContentLines(content?: string): number {
  if (!content) return 0
  return content.endsWith('\n') ? content.slice(0, -1).split('\n').length : content.split('\n').length
}

function codexFileChangeKind(change?: CodexFileChange): string {
  const kind = change?.kind
  if (typeof kind === 'string') return kind
  return typeof kind?.type === 'string' ? kind.type : ''
}

/**
 * Codex emits two flavors of `fileChange`:
 *   1. A real unified patch (`diff --git`/`---`/`@@` headers)
 *   2. The raw post-edit (or pre-delete) file contents in the `diff` field
 *
 * Branch on the shape and return everything the normalizer needs to
 * build the tool-call result, including the line counts that drive the
 * `+N / -N` chip in the UI. Keeps the case body in `normalizeEvent`
 * focused on assembling the event rather than reverse-engineering the
 * payload shape.
 */
function summarizeFileChange(firstChange?: CodexFileChange): {
  hasUnifiedPatch: boolean
  contentLikeDiff: string
  isDelete: boolean
  additions: number
  deletions: number
} {
  const diffString = firstChange?.diff
  const hasUnifiedPatch = isUnifiedPatch(diffString)
  const contentLikeDiff = diffString && !hasUnifiedPatch ? diffString : ''
  const isDelete = codexFileChangeKind(firstChange) === 'delete'

  if (hasUnifiedPatch) {
    const { additions, deletions } = summarizeDiff(diffString)
    return { hasUnifiedPatch, contentLikeDiff, isDelete, additions, deletions }
  }

  return {
    hasUnifiedPatch,
    contentLikeDiff,
    isDelete,
    additions: contentLikeDiff && !isDelete ? countContentLines(contentLikeDiff) : 0,
    deletions: contentLikeDiff && isDelete ? countContentLines(contentLikeDiff) : 0,
  }
}

function normalizeFileChangeForDisplay(change: CodexFileChange) {
  const diffString = change.diff
  const { hasUnifiedPatch, contentLikeDiff, isDelete, additions, deletions } =
    summarizeFileChange(change)

  return {
    path: change.path ?? 'unknown',
    ...(hasUnifiedPatch ? { diffString, diff: diffString } : {}),
    ...(contentLikeDiff && isDelete ? { beforeFullFileContent: contentLikeDiff } : {}),
    ...(contentLikeDiff && !isDelete ? { afterFullFileContent: contentLikeDiff } : {}),
    linesAdded: additions,
    linesRemoved: deletions,
    newFile: codexFileChangeKind(change) === 'add' || Boolean(contentLikeDiff && !isDelete),
  }
}

export class CodexAgentAdapter extends BaseAgentAdapter {
  readonly meta: AgentAdapterMeta = {
    id: CODEX_ADAPTER_ID,
    name: 'Codex',
    description: 'Adapter for Codex app-server',
    version: '1.0.0',
  }

  private readonly planDeltaTextByCallId = new Map<string, string>()
  private readonly mcpToolInfoByItemId = new Map<string, { serverId: string; toolName: string }>()

  canHandle(rawEvent: unknown): boolean {
    if (!rawEvent || typeof rawEvent !== 'object') return false
    const evt = rawEvent as Record<string, unknown>
    if (evt.__adapter === CODEX_ADAPTER_ID) return true
    if (typeof evt.method === 'string' && evt.method.startsWith('turn/')) return true
    if (typeof evt.method === 'string' && evt.method.startsWith('item/')) return true
    return false
  }

  resolveRunId(rawEvent: unknown): string {
    const evt = rawEvent as CodexNotification
    const directRunId = (evt as { runId?: string }).runId
    if (directRunId) return directRunId
    if (typeof (evt as { inspector_run_id?: string }).inspector_run_id === 'string') {
      return (evt as { inspector_run_id?: string }).inspector_run_id as string
    }
    const params = evt.params as { turnId?: string; threadId?: string } | undefined
    return params?.turnId || params?.threadId || evt.inspector_run_id || 'codex-run'
  }

  extractRawEvents(messages: ChatMessageLike[]): CodexNotification[] {
    const events: CodexNotification[] = []
    for (const message of messages) {
      for (const part of message.parts) {
        if (part.type === 'data-normalizedAgentEvent' && 'data' in part) {
          const data = part.data as CodexNotification
          if (this.canHandle(data)) {
            events.push(data)
          }
        } else if (part.type === 'data-agentEvent' && 'data' in part) {
          const data = part.data as CodexNotification
          if (this.canHandle(data)) {
            events.push(data)
          }
        }
      }
    }
    return events
  }

  normalizeEvent(rawEvent: unknown): AgentEvent | null {
    if (!this.canHandle(rawEvent)) return null
    const evt = rawEvent as CodexNotification
    const runId = this.resolveRunId(evt)
    const method = evt.method ?? ''
    const params = (evt.params as Record<string, unknown> | undefined) ?? {}

    // Log every incoming event method for streaming gap analysis (debug-level to avoid hot-path noise)
    const itemType = (params as { item?: { type?: string } }).item?.type
    log.debug(`[stream-event] method=${method || '(none)'}${itemType ? ` itemType=${itemType}` : ''}`)

    // Direct error events (e.g., spawn failures)
    const eventType = (evt as { type?: string }).type
    if (eventType === 'error' || method === 'error') {
      // Try to extract error message from various places in the event
      const message =
        (evt as { message?: string }).message ||
        (params as { message?: string }).message ||
        (params as { error?: { message?: string } }).error?.message ||
        (params as { error?: string }).error ||
        'Codex encountered an error'

      // If the binary is missing, surface as a log (minimal UI)
      const lower = message.toLowerCase()
      const isMissingBinary = lower.includes('codex cli not found') || lower.includes('set codex_path')
      if (isMissingBinary) {
        const logEvent: AgentLogEvent = {
          type: 'log',
          runId,
          text: message,
          source: 'codex',
          raw: evt,
        }
        return logEvent
      }

      const errorEvent: AgentErrorEvent = {
        type: 'error',
        runId,
        message,
        raw: evt,
      }
      return errorEvent
    }

    // item/agentMessage/delta -> streaming assistant text
    if (method === 'item/agentMessage/delta') {
      const text = (params as { delta?: string; text?: string }).delta ?? (params as { text?: string }).text ?? ''
      if (!text) return null
      // Filter out "None" responses - some models output this literally after tool calls
      if (text.trim().toLowerCase() === 'none') return null
      const itemId = (params as { itemId?: string }).itemId
      const assistantEvent: AgentAssistantEvent = {
        type: 'assistant',
        runId,
        text,
        modelCallId: itemId, // Use itemId to group deltas for the same message
        isFinal: false,
        raw: evt,
      }
      return assistantEvent
    }

    // item/reasoning/summaryTextDelta -> streaming thinking/reasoning text
    if (method === 'item/reasoning/summaryTextDelta') {
      const text = (params as { delta?: string }).delta ?? ''
      if (!text) return null
      const thinkingEvent: AgentThinkingEvent = {
        type: 'thinking',
        subtype: 'delta',
        runId,
        text,
        raw: evt,
      }
      return thinkingEvent
    }

    // item/reasoning/summaryPartAdded -> signal new reasoning step
    if (method === 'item/reasoning/summaryPartAdded') {
      const index = (params as { summaryIndex?: number }).summaryIndex
      // For the first part (index 0), emit a 'started' event to show "Thinking"
      if (typeof index === 'number' && index === 0) {
        const thinkingEvent: AgentThinkingEvent = {
          type: 'thinking',
          subtype: 'started',
          runId,
          text: '',
          raw: evt,
        }
        return thinkingEvent
      }
      // Add a separator for subsequent reasoning parts
      if (typeof index === 'number' && index > 0) {
        const thinkingEvent: AgentThinkingEvent = {
          type: 'thinking',
          subtype: 'delta',
          runId,
          text: '\n\n',
          raw: evt,
        }
        return thinkingEvent
      }
      return null
    }

    // item/reasoning/textDelta -> raw reasoning delta (more detailed than summary)
    if (method === 'item/reasoning/textDelta') {
      const text = (params as { delta?: string }).delta ?? ''
      if (!text) return null
      const thinkingEvent: AgentThinkingEvent = {
        type: 'thinking',
        subtype: 'delta',
        runId,
        text,
        raw: evt,
      }
      return thinkingEvent
    }

    // item/reasoning/summaryPartDone -> just signals ONE part is done, not all reasoning
    // Don't emit completion here - let the processor handle completion implicitly
    if (method === 'item/reasoning/summaryPartDone') {
      return null
    }

    // item/reasoning/contentPartAdded -> signal start of reasoning content
    if (method === 'item/reasoning/contentPartAdded') {
      const index = (params as { contentIndex?: number }).contentIndex
      // For the first content part, emit a 'started' event to show "Thinking"
      if (typeof index === 'number' && index === 0) {
        const thinkingEvent: AgentThinkingEvent = {
          type: 'thinking',
          subtype: 'started',
          runId,
          text: '',
          raw: evt,
        }
        return thinkingEvent
      }
      return null
    }

    // item/reasoning/contentPartDone -> just signals ONE part is done
    if (method === 'item/reasoning/contentPartDone') {
      return null
    }

    // item/reasoning/completed -> Don't emit completion here!
    // Let the processor handle thinking completion implicitly when:
    // - Assistant text arrives, or
    // - Turn completes (result event)
    // This ensures tool calls that happen during reasoning are properly grouped
    // as children of the thinking item.
    if (method === 'item/reasoning/completed') {
      return null
    }

    // item/commandExecution/outputDelta -> streaming command output
    if (method === 'item/commandExecution/outputDelta') {
      const delta = (params as { delta?: string }).delta ?? ''
      const itemId = (params as { itemId?: string }).itemId ?? `codex-cmd-${Date.now()}`
      if (!delta) return null
      const event: AgentToolCallEvent = {
        type: 'tool_call',
        subtype: 'streaming',
        runId,
        callId: itemId,
        toolName: 'CodexCommandExec',
        toolLabel: this.getToolLabel('CodexCommandExec', 'terminal'),
        args: {},
        streamingOutput: delta,
        raw: evt,
      }
      return event
    }

    // item/fileChange/outputDelta -> streaming file change (diff chunks)
    if (method === 'item/fileChange/outputDelta') {
      const delta = (params as { delta?: string }).delta ?? ''
      const itemId = (params as { itemId?: string }).itemId ?? `codex-file-${Date.now()}`
      if (!delta) return null
      const event: AgentToolCallEvent = {
        type: 'tool_call',
        subtype: 'streaming',
        runId,
        callId: itemId,
        toolName: 'CodexApplyPatch',
        toolLabel: this.getToolLabel('CodexApplyPatch', 'edit'),
        args: {},
        streamingOutput: delta,
        raw: evt,
      }
      return event
    }

    // item/mcpToolCall/progress -> MCP tool progress message
    if (method === 'item/mcpToolCall/progress') {
      const message = (params as { message?: string }).message ?? ''
      const itemId = (params as { itemId?: string }).itemId ?? `codex-mcp-${Date.now()}`
      if (!message) return null
      const cached = this.mcpToolInfoByItemId.get(itemId)
      const rawServer = (params as { server?: string }).server
      const rawTool = (params as { tool?: string; name?: string }).tool ?? (params as { name?: string }).name
      const mcpInfo = cached ?? resolveMcpToolIdentity(rawServer, rawTool, {
        allowUnprefixedServerTool: true,
      })
      const event: AgentToolCallEvent = {
        type: 'tool_call',
        subtype: 'streaming',
        runId,
        callId: itemId,
        toolName: 'CodexMcpTool',
        toolLabel: mcpInfo ? `${mcpInfo.toolName}:${mcpInfo.serverId}` : 'MCP Tool',
        args: mcpInfo ? { server: mcpInfo.serverId, name: mcpInfo.toolName } : {},
        streamingOutput: message,
        tool: buildMcpToolMetadata(mcpInfo),
        raw: evt,
      }
      return event
    }

    // Codex 0.130 native plan mode streams a markdown plan document
    // through item/plan/delta. Preserve the markdown so the UI can
    // render it as a plan card rather than flattening it into todos.
    if (method === 'item/plan/delta') {
      const delta = (params as { delta?: string }).delta ?? ''
      const itemId = (params as { itemId?: string }).itemId ?? `codex-plan-item-${runId}`
      if (!delta) return null

      const callId = `codex-plan-${runId}-${itemId}`
      const nextText = `${this.planDeltaTextByCallId.get(callId) ?? ''}${delta}`
      this.planDeltaTextByCallId.set(callId, nextText)

      const toolEvent: AgentToolCallEvent = {
        type: 'tool_call',
        subtype: 'completed',
        runId,
        callId,
        toolName: 'CodexPlan',
        toolLabel: 'Plan',
        args: {},
        result: {
          success: {
            markdown: nextText,
          },
        },
        raw: evt,
      }
      return toolEvent
    }

    // turn/plan/updated -> Agent's todo/plan list (the plan pill / plan row)
    if (method === 'turn/plan/updated') {
      const explanation = (params as { explanation?: string }).explanation
      const plan = (params as { plan?: Array<{ step: string; status: string }> }).plan ?? []
      
      if (plan.length === 0) return null
      
      // Convert plan items to the TodoWrite todo format
      const todos = plan.map((item, index) => ({
        id: `codex-plan-${index}`,
        content: item.step,
        // Normalize status: codex uses 'inProgress', the todo format uses 'in_progress'
        status: item.status === 'inProgress' ? 'in_progress' : item.status,
      }))
      
      // Use a stable callId so updates replace the previous plan
      const planCallId = `codex-plan-${runId}`
      
      const toolEvent: AgentToolCallEvent = {
        type: 'tool_call',
        subtype: 'completed',
        runId,
        callId: planCallId,
        toolName: 'CodexPlan',
        toolLabel: explanation || 'Plan',
        args: {},
        result: {
          success: {
            todos,
            totalCount: todos.length,
          },
        },
        raw: evt,
      }
      return toolEvent
    }

    // thread/tokenUsage/updated -> context event (window usage + last call's counts)
    if (method === 'thread/tokenUsage/updated') {
      const usage = (params as { tokenUsage?: { modelContextWindow?: number | null; last?: Record<string, unknown>; total?: Record<string, unknown> } }).tokenUsage
      if (!usage) return null
      const num = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)
      // The last call's total is the current window occupancy; the thread total
      // is cumulative and must not be reported as usedTokens. Cached = reads + writes.
      const cacheRead = num(usage.last?.cachedInputTokens)
      const cacheWrite = num(usage.last?.cacheWriteInputTokens)
      const contextEvent: AgentContextEvent = {
        type: 'context',
        subtype: 'updated',
        runId,
        usedTokens: num(usage.last?.totalTokens),
        maxTokens: num(usage.modelContextWindow),
        inputTokens: num(usage.last?.inputTokens),
        outputTokens: num(usage.last?.outputTokens),
        cachedTokens: cacheRead === undefined && cacheWrite === undefined ? undefined : (cacheRead ?? 0) + (cacheWrite ?? 0),
        contextSource: 'provider',
        raw: evt,
      }
      return contextEvent
    }

    // turn/completed -> result event
    if (method === 'turn/completed') {
      this.clearPlanDeltaTextForRun(runId)
      const resultEvent: AgentResultEvent = {
        type: 'result',
        runId,
        exitCode: 0,
        raw: evt,
      }
      return resultEvent
    }

    // turn/failed -> error
    if (method === 'turn/failed' || method === 'error') {
      this.clearPlanDeltaTextForRun(runId)
      const errorObj = (params as { error?: { message?: string; code?: string } }).error
      const message =
        errorObj?.message ||
        (params as { message?: string }).message ||
        (errorObj?.code ? `Codex error: ${errorObj.code}` : 'Codex turn failed')
      const errorEvent: AgentErrorEvent = {
        type: 'error',
        runId,
        message,
        raw: evt,
      }
      return errorEvent
    }

    // turn/started - check for any error in the turn data
    if (method === 'turn/started') {
      const turn = (params as { turn?: { error?: { message?: string } | null; status?: string } }).turn
      if (turn?.error?.message) {
        const errorEvent: AgentErrorEvent = {
          type: 'error',
          runId,
          message: turn.error.message,
          raw: evt,
        }
        return errorEvent
      }
      // No error, just ignore this event
      return null
    }

    if (method.startsWith('item/')) {
      const item = (params as { item?: CodexItem }).item
      if (item) {
        // userMessage items are the user's input being echoed back - ignore
        if (item.type === 'userMessage' || item.type === 'user_message') {
          return null
        }
        const result = this.normalizeItemEvent(item, method, runId, evt)
        if (result !== undefined) return result

        // If we have an item but couldn't normalize it, check if it has error info
        if (item.error || item.status === 'error') {
          const errorEvent: AgentErrorEvent = {
            type: 'error',
            runId,
            message: item.error?.message || item.text || `Codex item error (${item.type || 'unknown'})`,
            raw: evt,
          }
          return errorEvent
        }
      }
    }

    // turn/diff/updated is a cumulative diff summary - skip it since fileChange items
    // already provide individual diffs with better context (file paths, etc.)
    if (method === 'turn/diff/updated') {
      return null
    }

    // Known ignorable events — explicitly listed so gaps are visible
    const ignorableMethods = [
      'turn/progress',
      'item/delta',
      'thread/created',
      'thread/updated',
      'approval/requested',
      'approval/granted',
    ]
    if (ignorableMethods.includes(method)) {
      log.debug(`[stream-event-ignored] method=${method} (known ignorable)`)
      return null
    }

    // Unhandled event — log with full details for gap analysis
    log.warn(`[stream-event-gap] UNHANDLED method=${method}`, {
      params: Object.keys(params),
      itemType,
      hasItem: !!(params as { item?: unknown }).item,
    })
    log.warn('[codex.event_gap]', { method, itemType: itemType ?? 'none' })
    return null
  }

  /**
   * Returns an AgentEvent when the item maps to a UI event,
   * null when intentionally suppressed (known but not displayed),
   * or undefined when the item type is unrecognized (a gap).
   */
  private normalizeItemEvent(
    item: CodexItem,
    method: string,
    runId: string,
    raw: CodexNotification
  ): AgentEvent | null | undefined {

    switch (item.type) {
      // Support both camelCase (legacy app-server) and snake_case (v0.116+ / SDK) item types
      case 'agentMessage':
      case 'agent_message': {
        const text = item.text ?? ''
        // Filter out "None" responses - some models output this literally after tool calls
        if (text.trim().toLowerCase() === 'none') {
          return null
        }
        const assistantEvent: AgentAssistantEvent = {
          type: 'assistant',
          runId,
          text,
          modelCallId: item.id, // Use item.id to group with deltas
          isFinal: method === 'item/completed',
          raw,
        }
        return assistantEvent
      }
      case 'reasoning': {
        const isStarted = method === 'item/started'
        const isCompleted = method === 'item/completed'

        // item/completed should NOT emit text - it was already streamed via delta events
        // (summaryTextDelta, textDelta). The processor handles thinking completion implicitly
        // when assistant text arrives or turn ends.
        if (isCompleted) {
          return null
        }

        // For started, emit the started event to show "Thinking" indicator
        if (isStarted) {
          const thinkingEvent: AgentThinkingEvent = {
            type: 'thinking',
            subtype: 'started',
            runId,
            text: '',
            raw,
          }
          return thinkingEvent
        }

        return null
      }
      case 'plan': {
        if (method !== 'item/completed') {
          return null
        }

        const text = item.text ?? ''
        if (!text.trim()) {
          return null
        }

        const planCallId = `codex-plan-${runId}-${item.id ?? 'plan'}`
        const toolEvent: AgentToolCallEvent = {
          type: 'tool_call',
          subtype: 'completed',
          runId,
          callId: planCallId,
          toolName: 'CodexPlan',
          toolLabel: 'Plan',
          args: {},
          result: {
            success: {
              markdown: text,
            },
          },
          raw,
        }
        return toolEvent
      }
      case 'commandExecution':
      case 'command_execution': {
        const isInProgress = item.status === 'in_progress' || item.status === 'inProgress'

        // Skip in-progress events — Codex sends item/started and item/completed
        // within ~1ms for reads/greps, so emitting 'started' causes a brief flash
        // of "Reading…" before "Read". Let the completed event create the tool
        // directly as "read". Streaming output (outputDelta) still works
        // independently for long-running commands.
        if (isInProgress) {
          return null
        }

        const event: AgentToolCallEvent = {
          type: 'tool_call',
          subtype: 'completed',
          runId,
          callId: item.id ?? `codex-command-${Date.now()}`,
          toolName: 'CodexCommandExec',
          toolLabel: getCommandLabel(item.command),
          args: { command: item.command, cwd: item.cwd },
          result: {
            success: {
              command: item.command,
              stdout: stringField((item.result as { stdout?: unknown } | undefined)?.stdout) || stringField(item.aggregated_output),
              stderr: stringField((item.result as { stderr?: unknown } | undefined)?.stderr),
              exitCode: (item.result as { exitCode?: number })?.exitCode ?? item.exit_code ?? 0,
            },
          },
          raw,
        }
        return event
      }
      case 'fileChange':
      case 'file_change': {
        const subtype: AgentToolCallEvent['subtype'] =
          item.status === 'in_progress' ? 'started' : 'completed'
        const changes = item.changes ?? []
        const firstChange = changes[0]
        const isMultiFileChange = changes.length > 1
        const path = isMultiFileChange ? `${changes.length} files` : firstChange?.path ?? 'unknown'
        const diffString = firstChange?.diff
        const { hasUnifiedPatch, contentLikeDiff, isDelete, additions, deletions } =
          isMultiFileChange
            ? {
                hasUnifiedPatch: false,
                contentLikeDiff: '',
                isDelete: false,
                ...changes.reduce(
                  (totals, change) => {
                    const summary = summarizeFileChange(change)
                    return {
                      additions: totals.additions + summary.additions,
                      deletions: totals.deletions + summary.deletions,
                    }
                  },
                  { additions: 0, deletions: 0 },
                ),
              }
            : summarizeFileChange(firstChange)
        const event: AgentToolCallEvent = {
          type: 'tool_call',
          subtype,
          runId,
          callId: item.id ?? `codex-file-${Date.now()}`,
          toolName: 'CodexApplyPatch',
          toolLabel: this.getToolLabel('CodexApplyPatch', 'edit'),
          args: { path },
          result:
            subtype === 'completed'
              ? {
                  success: {
                    path,
                    ...(isMultiFileChange ? { files: changes.map(normalizeFileChangeForDisplay) } : {}),
                    ...(!isMultiFileChange && hasUnifiedPatch ? { diffString, diff: diffString } : {}),
                    ...(contentLikeDiff && isDelete ? { beforeFullFileContent: contentLikeDiff } : {}),
                    ...(contentLikeDiff && !isDelete ? { afterFullFileContent: contentLikeDiff } : {}),
                    linesAdded: additions,
                    linesRemoved: deletions,
                    newFile: isMultiFileChange
                      ? changes.length > 0 && changes.every((change) => codexFileChangeKind(change) === 'add')
                      : codexFileChangeKind(firstChange) === 'add',
                  },
                }
              : undefined,
          raw,
        }
        if (subtype === 'completed' && item.id) {
          this.mcpToolInfoByItemId.delete(item.id)
        }
        return event
      }
      case 'mcpToolCall':
      case 'mcp_tool_call': {
        const subtype: AgentToolCallEvent['subtype'] =
          item.status === 'in_progress' ? 'started' : 'completed'
        // Extract MCP tool info from the Codex item
        // Codex uses: server (e.g., "inspector-gateway") and tool (e.g., "vercel__list_teams")
        const rawServer = (item as any).server ?? 'MCP'
        const rawTool = (item as any).tool ?? 'tool_call'
        const mcpArgs = (item as any).arguments ?? {}
        const { serverId: displayServer, toolName: displayTool } = resolveMcpToolIdentity(rawServer, rawTool, {
          allowUnprefixedServerTool: true,
        })
        if (item.id) {
          this.mcpToolInfoByItemId.set(item.id, { serverId: displayServer, toolName: displayTool })
        }
        
        const event: AgentToolCallEvent = {
          type: 'tool_call',
          subtype,
          runId,
          callId: item.id ?? `codex-mcp-${Date.now()}`,
          toolName: 'CodexMcpTool',
          toolLabel: `${displayTool}:${displayServer}`,
          args: { server: displayServer, name: displayTool, ...mcpArgs },
          result: subtype === 'completed' ? this.normalizeMcpToolResult(item.result) : undefined,
          tool: buildMcpToolMetadata(displayServer, displayTool),
          raw,
        }
        return event
      }
      case 'webSearch':
      case 'web_search': {
        const subtype: AgentToolCallEvent['subtype'] =
          method === 'item/completed' || method.endsWith('/completed') || item.status === 'completed'
            ? 'completed'
            : 'started'
        const query = typeof item.query === 'string' && item.query.trim() ? item.query.trim() : undefined
        const event: AgentToolCallEvent = {
          type: 'tool_call',
          subtype,
          runId,
          callId: item.id ?? `codex-search-${Date.now()}`,
          toolName: 'CodexWebSearch',
          toolLabel: query
            ? `${subtype === 'completed' ? 'Searched' : 'Searching'} web for "${query}"`
            : subtype === 'completed' ? 'Searched web' : this.getToolLabel('CodexWebSearch', 'search'),
          args: query ? { query } : {},
          raw,
        }
        return event
      }
      case 'todo_list': {
        const todoItems = (item as unknown as { items?: Array<{ text: string; completed: boolean }> }).items ?? []
        if (todoItems.length === 0) return null
        const todos = todoItems.map((t, index) => ({
          id: `codex-todo-${index}`,
          content: t.text,
          status: t.completed ? 'completed' : 'pending',
        }))
        const planCallId = `codex-plan-${runId}`
        const toolEvent: AgentToolCallEvent = {
          type: 'tool_call',
          subtype: 'completed',
          runId,
          callId: planCallId,
          toolName: 'CodexPlan',
          toolLabel: 'Plan',
          args: {},
          result: {
            success: {
              todos,
              totalCount: todos.length,
            },
          },
          raw,
        }
        return toolEvent
      }
      case 'error': {
        // Try to extract error message from various places
        const message =
          item.error?.message ||
          item.text ||
          (item as { message?: string }).message ||
          (typeof item.result === 'string' ? item.result : null) ||
          (item.result && typeof item.result === 'object' && 'message' in item.result
            ? String((item.result as { message: unknown }).message)
            : null) ||
          'Codex encountered an error'
        const errorEvent: AgentErrorEvent = {
          type: 'error',
          runId,
          message,
          raw,
        }
        return errorEvent
      }
      default:
        log.warn(`[stream-event-gap] UNHANDLED item type=${item.type}`, {
          method,
          itemId: item.id,
          status: item.status,
          keys: Object.keys(item),
        })
        return undefined
    }
  }

  getToolKind(toolName: string): ToolKind {
    if (toolName === 'CodexCommandExec') return 'terminal'
    if (toolName === 'CodexApplyPatch') return 'edit'
    if (toolName === 'CodexWebSearch') return 'search'
    return super.getToolKind(toolName)
  }

  getToolLabel(toolName: string, kind: ToolKind): string {
    if (CODEX_TOOL_LABELS[toolName]) {
      return CODEX_TOOL_LABELS[toolName]
    }
    return super.getToolLabel(toolName, kind)
  }

  private normalizeMcpToolResult(result: unknown): { success?: unknown; error?: unknown } {
    if (result && typeof result === 'object' && ('success' in result || 'error' in result)) {
      return result as { success?: unknown; error?: unknown }
    }
    return { success: result }
  }

  private clearPlanDeltaTextForRun(runId: string): void {
    for (const key of this.planDeltaTextByCallId.keys()) {
      if (key.startsWith(`codex-plan-${runId}-`)) {
        this.planDeltaTextByCallId.delete(key)
      }
    }
  }
}

export const codexAdapter = new CodexAgentAdapter()
