import { existsSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'
import type { PlanEntry, SessionUpdate, ToolCallUpdate } from '@agentclientprotocol/sdk'
import type {
  AgentPermissionDecisionId,
  AgentPermissionDecisionOption,
  AgentPermissionRequest,
  AgentPlanProposal,
  ToolMetadata,
} from '@inspector/chat-core'
import * as canonicalEvents from '@inspector/chat-core/agent/canonical-radius-events'
import { radiusBrowserToolCall } from './browser-mcp.ts'
import type { RuntimeAgentCanonicalEventInput, RuntimeAgentTurnStartInput } from '@main/lib/agent-runtime/extensions/types.ts'

const { filePatchFromPayload } = (Reflect.get(canonicalEvents, 'default') ?? canonicalEvents) as typeof canonicalEvents

export interface AcpTranscriptOptions {
  provider: string
  label: string
  /**
   * The harness manifest opted into Plan mode and this turn runs in it. ACP
   * `plan` updates then render as a native plan-proposal card instead of a
   * system-notice checklist.
   */
  planMode?: boolean
}

function planChecklistMarkdown(entries: readonly PlanEntry[]): string {
  return entries.map((entry) =>
    `- [${entry.status === 'completed' ? 'x' : ' '}] ${entry.content}`).join('\n')
}

const OUTPUT_LIMIT = 64 * 1024

/** Keeps the start and the end of a long output. */
function clipOutput(text: string): string {
  if (text.length <= OUTPUT_LIMIT) return text
  const half = OUTPUT_LIMIT / 2 - 100
  return `${text.slice(0, half)}\n... output shortened ...\n${text.slice(-half)}`
}

/** claude-agent-acp marks what a subagent does with the call that started it. Its result still arrives on that call. */
function isSubagentCall({ _meta }: ToolCallUpdate): boolean {
  return (_meta as { claudeCode?: { parentToolUseId?: string } } | null | undefined)?.claudeCode?.parentToolUseId !== undefined
}

/** The next piece of a command's output, which codex-acp sends beside the call instead of in it. */
function outputChunk({ _meta }: ToolCallUpdate): string | undefined {
  const { terminal_output_delta: chunk } = (_meta ?? {}) as { terminal_output_delta?: { data?: unknown } }
  return typeof chunk?.data === 'string' ? chunk.data : undefined
}

/** What a tool returned, without the code fence some agents put around all of it. */
function toolText(tool: ToolCallUpdate): string | undefined {
  const text = tool.content?.flatMap((content) =>
    content?.type === 'content' && content.content?.type === 'text' ? [content.content.text] : []).join('\n')
  // Claude sends a command's description as its content until there is output.
  if (text && text === (tool.rawInput as { description?: unknown } | undefined)?.description) return ''
  return text?.match(/^(`{3,})\w*\n([^]*?)\n?\1$/)?.[2] ?? text
}

export class AcpTranscript {
  private segment = 0
  private message = ''
  private thinking = ''
  private readonly diffs = new Map<string, NonNullable<ToolCallUpdate['content']>>()
  private readonly tools = new Map<string, ToolCallUpdate>()
  private planMarkdown: string | undefined
  private planReviewId: string | undefined
  private readonly questions = new Set<string>()
  private readonly hidden = new Set<string>()
  private readonly commandOutput = new Map<string, string>()
  private readonly shownOutput = new Map<string, string>()

  constructor(
    private readonly input: RuntimeAgentTurnStartInput,
    private readonly runId: string,
    private readonly options: AcpTranscriptOptions,
  ) {}

  /** Takes the plan out of an agent's request to start on it. False when the request is about something else. */
  reviewPlan(tool: ToolCallUpdate): boolean {
    const plan = tool.kind === 'switch_mode' && tool.rawInput && typeof tool.rawInput === 'object'
      ? (tool.rawInput as { plan?: unknown }).plan
      : undefined
    if (typeof plan !== 'string' || !plan.trim()) return false
    this.planReviewId = tool.toolCallId
    this.showPlan(plan)
    return true
  }

  /** The agent handed over its plan this turn. Some agents call a turn that ends this way cancelled. */
  get reviewedPlan(): boolean {
    return this.planReviewId !== undefined
  }

  /** Calls that are not worth a row: loading tools, and handing over a plan, which has its own card. */
  private isPlumbing(update: ToolCallUpdate): boolean {
    if (this.hidden.has(update.toolCallId)) return true
    const { name, kind } = update
    if (name !== 'ToolSearch' && !(this.options.planMode && kind === 'switch_mode')) return false
    this.hidden.add(update.toolCallId)
    return true
  }

  private showPlan(markdown: string): void {
    this.closeThinking()
    this.closeMessage()
    this.planMarkdown = markdown
    this.emit('tool.started', this.planPayload(markdown), 'running', this.planToolId)
  }

  trackedToolCall(toolCallId: string): ToolCallUpdate | undefined {
    return this.tools.get(toolCallId)
  }

  private emit(
    kind: RuntimeAgentCanonicalEventInput['kind'],
    payload: Record<string, unknown>,
    status?: RuntimeAgentCanonicalEventInput['status'],
    parentId?: string,
  ): void {
    this.input.sink.emitCanonicalEvents?.(
      [{ kind, payload, status, parentId, source: this.options.provider, runId: this.runId }],
      this.input.request.context.runtime.model,
    )
  }

  private get planToolId(): string {
    return `acp-plan-${this.runId}`
  }

  private planPayload(markdown: string): Record<string, unknown> {
    const metadata: ToolMetadata = {
      kind: 'plan',
      protocol: 'native',
      isExploreLike: false,
      provider: this.options.provider,
    }
    return {
      tool: metadata,
      projectPath: this.input.cwd,
      toolId: this.planToolId,
      toolName: 'AcpPlan',
      label: 'Plan',
      args: { markdown },
    }
  }

  private planProposal(): AgentPlanProposal {
    return {
      proposalId: this.planToolId,
      requestId: this.input.requestId,
      provider: this.options.provider,
      interaction: 'after-turn',
      state: 'awaiting-response',
      actions: [
        { id: 'implement', label: 'Implement plan', intent: 'accept', primary: true },
        { id: 'revise', label: 'Revise the plan', intent: 'revise', requiresGuidance: true },
        { id: 'dismiss', label: 'Dismiss', intent: 'dismiss' },
      ],
    }
  }

  private closeThinking(): void {
    if (!this.thinking) return
    this.emit('reasoning.completed', { text: this.thinking })
    this.thinking = ''
  }

  private closeMessage(final = false): void {
    if (!this.message) return
    this.emit('message.completed', {
      itemId: `${this.runId}:message:${this.segment++}`,
      role: 'assistant',
      text: this.message,
      phase: final ? 'final_answer' : 'commentary',
    })
    this.message = ''
  }

  update(update: SessionUpdate): void {
    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
        if (update.content?.type !== 'text' || !update.content.text) break
        this.closeThinking()
        this.message += update.content.text
        this.emit('message.delta', {
          itemId: `${this.runId}:message:${this.segment}`,
          role: 'assistant',
          text: update.content.text,
        })
        break
      case 'agent_thought_chunk':
        if (update.content?.type !== 'text' || !update.content.text) break
        this.closeMessage()
        if (!this.thinking) this.emit('reasoning.started', { text: '' })
        this.thinking += update.content.text
        this.emit('reasoning.delta', { text: update.content.text })
        break
      case 'tool_call':
      case 'tool_call_update':
        if (update.toolCallId === this.planReviewId || isSubagentCall(update) || this.isPlumbing(update)) break
        this.closeThinking()
        this.closeMessage()
        this.updateTool(update)
        break
      case 'plan': {
        if (!Array.isArray(update.entries)) break
        const markdown = planChecklistMarkdown(update.entries)
        if (!markdown.trim()) {
          // ACP sends complete snapshots: an empty list retracts the previous plan.
          this.finishPlan(false)
          break
        }
        if (!this.options.planMode) {
          this.emit('system.notice', { level: 'info', message: markdown })
          break
        }
        this.showPlan(markdown)
        break
      }
      case 'usage_update':
        if (typeof update.used !== 'number' || typeof update.size !== 'number') break
        this.emit('context.updated', {
          usedTokens: update.used,
          maxTokens: update.size,
        })
        break
      default:
        // Unknown or control-plane updates (available_commands_update, session_info_update, etc.)
        // are safely ignored in the turn transcript.
        break
    }
  }

  private updateTool(update: ToolCallUpdate): void {
    const previous = this.tools.get(update.toolCallId)
    const tool = { ...previous, ...update }
    this.tools.set(update.toolCallId, tool)
    if (update.content?.some((item) => item.type === 'diff')) {
      this.diffs.set(update.toolCallId, update.content)
    }
    const chunk = outputChunk(update)
    if (chunk) this.commandOutput.set(tool.toolCallId, clipOutput((this.commandOutput.get(tool.toolCallId) ?? '') + chunk))
    const payload = this.toolPayload(tool)
    const terminal = tool.status === 'completed' || tool.status === 'failed'
    if (!previous) this.emit('tool.started', payload, tool.status === 'pending' ? 'blocked' : 'running', tool.toolCallId)
    if (terminal) {
      if (previous?.status !== tool.status || update.content || update.rawOutput) {
        this.emit('tool.completed', payload, tool.status === 'failed' ? 'failed' : 'completed', tool.toolCallId)
      }
      if (tool.status === 'completed') this.emitPatches(tool)
      this.diffs.delete(tool.toolCallId)
      this.commandOutput.delete(tool.toolCallId)
      this.shownOutput.delete(tool.toolCallId)
    } else if (previous) {
      this.emit('tool.output.delta', { ...payload, text: chunk ?? this.newOutput(tool) }, 'running', tool.toolCallId)
    }
  }

  /** The chat adds each update to the output it has, and agents send all of it every time. */
  private newOutput(tool: ToolCallUpdate): string | undefined {
    const output = toolText(tool)
    if (!output) return undefined
    const shown = this.shownOutput.get(tool.toolCallId) ?? ''
    this.shownOutput.set(tool.toolCallId, output)
    return output.startsWith(shown) ? output.slice(shown.length) : output
  }

  private emitPatches(tool: ToolCallUpdate): void {
    for (const content of this.diffs.get(tool.toolCallId) ?? []) {
      if (content.type !== 'diff') continue
      const absolutePath = resolve(this.input.cwd, content.path)
      const path = relative(this.input.cwd, absolutePath)
      if (!path || path === '..' || path.startsWith('../') || path.startsWith('..\\') || isAbsolute(path)) continue
      // A diff can also use an empty string when a file is cleared.
      const deleted = content.newText == null || (content.newText === '' && !existsSync(absolutePath))
      const file = filePatchFromPayload({
        path,
        kind: deleted ? 'delete' : content.oldText == null ? 'add' : 'modify',
        beforeFullFileContent: content.oldText,
        afterFullFileContent: content.newText,
      })
      if (file) {
        this.emit('file.patch.updated', {
          toolId: tool.toolCallId,
          toolName: tool.kind ?? 'edit',
          file,
          projectPath: this.input.cwd,
        }, 'completed', tool.toolCallId)
      }
    }
  }

  private toolPayload(tool: ToolCallUpdate): Record<string, unknown> {
    const args = typeof tool.rawInput === 'object' && tool.rawInput !== null ? tool.rawInput : undefined
    const output = toolText(tool) || this.commandOutput.get(tool.toolCallId)
    const browser = radiusBrowserToolCall(tool)
    if (browser) return this.browserPayload(tool, browser)
    const kind: ToolMetadata['kind'] = this.questions.has(tool.toolCallId) ? 'question'
      : tool.kind === 'execute' ? 'terminal'
      : tool.kind === 'move' || tool.kind === 'delete' ? 'edit'
        : tool.kind === 'fetch' ? 'browser'
          : tool.kind === 'edit' || tool.kind === 'read' || tool.kind === 'search' ? tool.kind
            : 'unknown'
    const metadata: ToolMetadata = {
      kind,
      protocol: kind === 'terminal' ? 'bash' : 'native',
      isExploreLike: kind === 'read' || kind === 'search',
      provider: this.options.provider,
    }
    return {
      tool: metadata,
      projectPath: this.input.cwd,
      toolId: tool.toolCallId,
      toolName: tool.kind ?? 'tool',
      name: tool.kind ?? 'tool',
      label: tool.title ?? `${this.options.label} tool`,
      args,
      text: output,
      result: output || tool.rawOutput,
    }
  }

  private browserPayload(tool: ToolCallUpdate, { tool: name, args }: { tool: string; args: unknown }) {
    const { result, error } = (tool.rawOutput ?? {}) as {
      result?: { content?: Array<{ text?: unknown }> } | null
      error?: { message?: unknown } | null
    }
    const text = typeof error?.message === 'string' ? error.message
      : result?.content?.flatMap(item => typeof item.text === 'string' ? [item.text] : []).join('\n') ?? toolText(tool)
    const metadata: ToolMetadata = {
      kind: 'browser', protocol: 'mcp', isExploreLike: false, provider: this.options.provider,
    }
    return {
      tool: metadata,
      projectPath: this.input.cwd,
      toolId: tool.toolCallId,
      toolName: name,
      name,
      label: tool.title ?? name,
      args,
      text,
      result: text,
    }
  }

  requestPermission(
    tool: ToolCallUpdate,
    permissionId: string,
    decisions: AgentPermissionDecisionOption[],
    question?: AgentPermissionRequest,
  ): void {
    this.closeThinking()
    this.closeMessage()
    if (question) this.questions.add(tool.toolCallId)
    const merged = { ...this.tools.get(tool.toolCallId), ...tool }
    if (!this.tools.has(tool.toolCallId)) this.updateTool(merged)
    this.emit('permission.requested', {
      ...this.toolPayload(merged),
      permissionId,
      request: question ?? {
        permissionId,
        requestId: this.input.requestId,
        provider: this.options.provider,
        summary: merged.title ?? `${this.options.label} requests permission`,
        details: {
          files: merged.locations?.map((location) => location.path),
          reason: merged.content?.flatMap((item) =>
            item?.type === 'content' && item.content?.type === 'text' ? [item.content.text] : []).join('\n'),
        },
        decisions,
      },
    }, 'blocked', tool.toolCallId)
  }

  resolvePermission(tool: ToolCallUpdate, permissionId: string, decision?: AgentPermissionDecisionId): void {
    this.emit(decision ? 'permission.resolved' : 'permission.cancelled', {
      ...this.toolPayload({ ...this.tools.get(tool.toolCallId), ...tool }),
      permissionId,
      decision,
    }, decision ? 'completed' : 'cancelled', tool.toolCallId)
  }

  finish(options: { proposePlan?: boolean } = {}): void {
    this.closeThinking()
    this.closeMessage(true)
    for (const tool of this.tools.values()) {
      if (tool.status === 'completed' || tool.status === 'failed') continue
      this.emit('tool.completed', this.toolPayload(tool), 'cancelled', tool.toolCallId)
    }
    this.tools.clear()
    this.commandOutput.clear()
    this.shownOutput.clear()
    this.diffs.clear()
    this.finishPlan(options.proposePlan === true)
  }

  private finishPlan(proposePlan: boolean): void {
    if (this.planMarkdown) {
      const markdown = this.planMarkdown
      this.planMarkdown = undefined
      if (proposePlan && this.options.planMode) {
        // ACP has no approval request mid-turn; hand the plan back to Radius
        // when the turn ends and let the user approve or revise it in chat.
        this.emit('tool.completed', {
          ...this.planPayload(markdown),
          result: { success: { markdown, title: 'Plan' } },
          planProposal: this.planProposal(),
        }, 'completed', this.planToolId)
      } else {
        this.emit('tool.completed', this.planPayload(markdown), 'cancelled', this.planToolId)
      }
    }
  }
}
