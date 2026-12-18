/**
 * Tool routing helpers — moved from `app/components/ui/chat/agent/tools/helpers.ts`.
 *
 * Pure predicates + classification utilities the shared `ToolEventRenderer`
 * uses to dispatch each `ToolItem` to the right specialized view.
 */

import {
  isCompactionItem,
  isMcpTool,
  isPlanItem,
  isQuestionItem,
  isSkillItem,
  isSubagentItem,
  parseMcpToolIdentity,
  resolveMcpToolIdentity,
  type ToolItem,
} from '@inspector/chat-core'
import type { ToolHostMcpPendingToolCall } from './ToolHostContext'

export { isMcpTool }
export {
  getDirectoryName,
  getDirectoryPath,
  getFileName,
} from '../helpers/toolViewUtils'

/** Tool kinds the shared renderer can dispatch to. */
export type ToolType =
  | 'grep'
  | 'semantic-search'
  | 'read'
  | 'edit'
  | 'write'
  | 'ls'
  | 'terminal'
  | 'browser'
  | 'search'
  | 'todos'
  | 'lints'
  | 'mcp'
  | 'skill'
  | 'unknown'

const LS_COMMAND_PATTERNS = [
  /\bls\s*$/,
  /\bls\s+(-[a-zA-Z]+\s+)*[^|&;]*$/,
  /\btree\b/,
  /\bpwd\s*$/,
]

const READ_COMMAND_PATTERNS = [
  /\bcat\s+/,
  /\bhead\s+/,
  /\btail\s+/,
  /\bless\s+/,
  /\bmore\s+/,
  /\bsed\s+-n\s+/,
]

const SEARCH_COMMAND_PATTERNS = [
  /\bgrep\b/,
  /\brg\b/,
  /\bag\b/,
  /\back\b/,
]

function extractInnerCommand(command: string): string {
  const shellWrapperMatch = command.match(/(?:\/bin\/(?:zsh|bash|sh)|zsh|bash|sh)\s+(?:-[a-z]+\s+)*['"]?(.+?)['"]?$/)
  if (shellWrapperMatch) return shellWrapperMatch[1].trim()
  return command.trim()
}

export function isCodexLsCommand(payload?: unknown): boolean {
  if (!payload || typeof payload !== 'object') return false
  const p = payload as Record<string, unknown>
  const args = p.args as Record<string, unknown> | undefined
  const result = p.result as Record<string, unknown> | undefined
  const success = result?.success as Record<string, unknown> | undefined
  const rawCommand = (success?.command ?? args?.command ?? '') as string
  if (!rawCommand) return false
  const command = extractInnerCommand(rawCommand)
  return LS_COMMAND_PATTERNS.some((pattern) => pattern.test(command))
}

export function isCodexReadCommand(payload?: unknown): boolean {
  if (!payload || typeof payload !== 'object') return false
  const p = payload as Record<string, unknown>
  const args = p.args as Record<string, unknown> | undefined
  const result = p.result as Record<string, unknown> | undefined
  const success = result?.success as Record<string, unknown> | undefined
  const rawCommand = (success?.command ?? args?.command ?? '') as string
  if (!rawCommand) return false
  const command = extractInnerCommand(rawCommand)
  return READ_COMMAND_PATTERNS.some((pattern) => pattern.test(command))
}

export interface CodexSearchPayloadShape {
  args?: { command?: string; cwd?: string }
  result?: {
    success?: { command?: string; stdout?: string; stderr?: string; exitCode?: number }
    error?: string
  }
  streamingOutput?: string
}

export function isCodexSearchCommand(payload?: unknown): payload is CodexSearchPayloadShape {
  if (!payload || typeof payload !== 'object') return false
  const p = payload as Record<string, unknown>
  const args = p.args as Record<string, unknown> | undefined
  const result = p.result as Record<string, unknown> | undefined
  const success = result?.success as Record<string, unknown> | undefined
  const rawCommand = (success?.command ?? args?.command ?? '') as string
  if (!rawCommand) return false
  const command = extractInnerCommand(rawCommand)
  return SEARCH_COMMAND_PATTERNS.some((pattern) => pattern.test(command))
}

export function extractSearchPattern(command?: string): string | null {
  if (!command) return null
  const innerCmd = extractInnerCommand(command)
  const parts = innerCmd.split(/\s*&&\s*/)
  const searchPart = parts.find((p) => SEARCH_COMMAND_PATTERNS.some((pattern) => pattern.test(p)))
  if (!searchPart) return null
  const quotedMatch = searchPart.match(/(?:grep|rg|ag|ack)\s+(?:[^\s]*\s+)*["']([^"']+)["']/)
  if (quotedMatch) return quotedMatch[1]
  const unquotedMatch = searchPart.match(/(?:grep|rg|ag|ack)\s+(?:-\w+\s+)*([^\s"'-][^\s]*)(?:\s|$)/)
  if (unquotedMatch && !unquotedMatch[1].startsWith('-')) return unquotedMatch[1]
  return null
}

export function isBashFindCommand(payload?: unknown): boolean {
  if (!payload || typeof payload !== 'object') return false
  const p = payload as Record<string, unknown>
  const args = p.args as Record<string, unknown> | undefined
  const result = p.result as Record<string, unknown> | undefined
  const success = result?.success as Record<string, unknown> | undefined
  const rawCommand = (success?.command ?? args?.command ?? '') as string
  if (!rawCommand) return false
  const command = extractInnerCommand(rawCommand)
  return /^\s*find\b/.test(command)
}

export function isCodexFindCommand(payload?: unknown): boolean {
  return isBashFindCommand(payload)
}

export function isBashLsCommand(payload?: unknown): boolean {
  if (!payload || typeof payload !== 'object') return false
  const p = payload as Record<string, unknown>
  const args = p.args as Record<string, unknown> | undefined
  const result = p.result as Record<string, unknown> | undefined
  const success = result?.success as Record<string, unknown> | undefined
  const rawCommand = (success?.command ?? args?.command ?? '') as string
  if (!rawCommand) return false
  const command = extractInnerCommand(rawCommand)
  return /^\s*ls\b/.test(command)
}

/** Identity slice the kind-first routing predicates need. */
export type ToolRoutingIdentity = Pick<ToolItem, 'toolName' | 'tool'>

/**
 * QUARANTINED legacy check: rows literally named `task` (the pre-0.3.x
 * Claude SDK / Pi subagent tool) keep the rich Task card. This is name-only
 * on purpose — kind-declared subagents render the one-line row, and this
 * check must run BEFORE the subagent routing so journaled Task cards never
 * downgrade. Do not extend.
 */
export function isTaskTool(toolName?: string): boolean {
  return toolName?.toLowerCase() === 'task'
}

/**
 * Kind-first routing predicates: declared `tool.kind` wins, with the
 * quarantined legacy name table (chat-core `legacy-harness-compat`) as the
 * fallback for events that never passed the hydration chokepoint.
 */
export function isSubagentTool(item: ToolRoutingIdentity): boolean {
  return isSubagentItem(item.tool, item.toolName)
}

export function isSkillTool(item: ToolRoutingIdentity): boolean {
  return isSkillItem(item.tool, item.toolName)
}

export function isCompactionTool(item: ToolRoutingIdentity): boolean {
  return isCompactionItem(item.tool, item.toolName)
}

export function isQuestionTool(item: ToolRoutingIdentity): boolean {
  return isQuestionItem(item.tool, item.toolName)
}

export function isPlanTool(item: ToolRoutingIdentity): boolean {
  return isPlanItem(item.tool, item.toolName)
}

export function getSkillDisplayName(skillId?: string): string {
  if (!skillId) return 'skill'
  const parts = skillId.split(':')
  return parts[parts.length - 1] || skillId
}

export function isImageProcessingEdit(toolType: string, payload?: unknown): boolean {
  if (toolType !== 'edit') return false
  if (!payload || typeof payload !== 'object') return true
  const p = payload as Record<string, unknown>
  const args = p.args as Record<string, unknown> | undefined
  const result = p.result as Record<string, unknown> | undefined
  const success = result?.success as Record<string, unknown> | undefined
  const path = (args?.path ?? args?.file_path ?? args?.target_file ?? success?.path ?? '') as string
  if (!path) return true
  const lowerPath = path.toLowerCase()
  return /\.(png|jpg|jpeg|gif|webp|svg|bmp|ico|tiff?)$/.test(lowerPath)
}

export function isGenericFileWrite(payload?: unknown): boolean {
  if (!payload || typeof payload !== 'object') return false
  const p = payload as Record<string, unknown>
  const args = p.args as Record<string, unknown> | undefined
  const result = p.result as Record<string, unknown> | undefined
  if (!args) return false
  const hasFilePath = typeof args.filePath === 'string' && args.filePath.length > 0
  const hasContent = typeof args.content === 'string'
  const successResult = result?.success
  const isSuccessfulWrite = typeof successResult === 'string' &&
    (successResult.toLowerCase().includes('wrote') || successResult.toLowerCase().includes('created'))
  return hasFilePath && hasContent && (isSuccessfulWrite || !result)
}

export function hasEditableContent(payload?: unknown): boolean {
  if (!payload || typeof payload !== 'object') return false
  const p = payload as Record<string, unknown>
  const result = p.result as Record<string, unknown> | undefined
  const success = result?.success as Record<string, unknown> | undefined
  if (!success) return false
  const hasFullContent = typeof success.afterFullFileContent === 'string'
  const hasLineChanges = typeof success.linesAdded === 'number' || typeof success.linesRemoved === 'number'
  const hasDiff = typeof success.patch === 'string' || typeof success.diffString === 'string' || typeof success.diff === 'string'
  return hasFullContent || hasLineChanges || hasDiff
}

export function parseMcpToolName(toolName?: string): { serverName: string; mcpToolName: string } | null {
  if (!toolName || !isMcpTool(toolName)) return null
  const parsed = parseMcpToolIdentity(toolName)
  if (parsed) return { serverName: parsed.serverId, mcpToolName: parsed.toolName }
  return { serverName: 'mcp', mcpToolName: toolName }
}

export function extractWrappedMcpToolInfo(
  toolName?: string,
  payload?: unknown,
): { serverId?: string; mcpToolName?: string } {
  let serverId: string | undefined
  let mcpToolName: string | undefined

  if (toolName?.includes('__')) {
    const parts = toolName.split('__')
    if (parts.length >= 4 && parts[0].toLowerCase() === 'mcp') {
      serverId = parts[2]
      mcpToolName = parts.slice(3).join('_')
    } else if (parts.length >= 3 && parts[0].toLowerCase() === 'mcp') {
      serverId = parts[1]
      mcpToolName = parts.slice(2).join('_')
    }
  }

  if (payload && typeof payload === 'object') {
    const payloadObj = payload as Record<string, unknown>
    const args = payloadObj.args as Record<string, unknown> | undefined
    const lowerToolName = toolName?.toLowerCase()
    if (lowerToolName === 'codexmcptool' && args) {
      const parsed = resolveMcpToolIdentity(args.server, args.name)
      serverId = parsed.serverId
      mcpToolName = parsed.toolName
    }
    if (lowerToolName === 'callmcptool' && args) {
      const parsed = resolveMcpToolIdentity(args.server, args.toolName ?? args.name)
      serverId = parsed.serverId
      mcpToolName = parsed.toolName
    }
  }

  return { serverId, mcpToolName }
}

export function findMatchingPendingMcpToolCall(
  pendingToolCalls: ToolHostMcpPendingToolCall[],
  toolName: string | undefined,
  payload: unknown,
  runId: string | undefined,
): ToolHostMcpPendingToolCall | undefined {
  const parsedMcpTool = parseMcpToolName(toolName)
  const wrappedMcpTool = extractWrappedMcpToolInfo(toolName, payload)

  return pendingToolCalls.find((pendingCall) => {
    const serverMatch = wrappedMcpTool.serverId
      ? pendingCall.serverId === wrappedMcpTool.serverId
      : pendingCall.serverId === parsedMcpTool?.serverName
    const toolMatch = wrappedMcpTool.mcpToolName
      ? pendingCall.toolName === wrappedMcpTool.mcpToolName
      : pendingCall.toolName === parsedMcpTool?.mcpToolName
    const runIdMatch = !runId || !pendingCall.runId || pendingCall.runId === 'default' || pendingCall.runId === runId
    return serverMatch && toolMatch && runIdMatch
  })
}

export type CodexCommandViewKind = 'search' | 'find' | 'ls' | 'read' | 'terminal'

/**
 * Which rich command view a command-execution row gets.
 *
 * Declared metadata first: a normalizer that sub-classified the command
 * (codex stamps `read`/`ls`/`grep` + the command string) routes on its kind —
 * `find` vs the grep search view is a presentational split made from the
 * declared command, not a ToolKind. Rows declared plain `terminal` (claude,
 * cursor — their normalizers don't sub-classify) and journaled events without
 * a declared command fall back to the legacy payload sniff.
 */
export function getCodexCommandViewKind(item: ToolRoutingIdentity, payload?: unknown): CodexCommandViewKind {
  const declared = item.tool
  if (declared?.command) {
    const inner = extractInnerCommand(declared.command)
    if (declared.kind === 'grep') return /^\s*find\b/.test(inner) ? 'find' : 'search'
    if (declared.kind === 'ls') return 'ls'
    if (declared.kind === 'read') return 'read'
  }
  if (isCodexSearchCommand(payload)) return 'search'
  if (isCodexFindCommand(payload)) return 'find'
  if (isCodexLsCommand(payload)) return 'ls'
  if (isCodexReadCommand(payload)) return 'read'
  return 'terminal'
}

/**
 * Detect tool type from tool label or tool name.
 * Supports Cursor, Claude Code, Codex, and OpenCode tool labels/names.
 *
 * Detection order matters: more specific matches must come first. We check
 * web_search before the generic "searching" substring so OpenCode's
 * `web_search` tool routes to the WebSearch view, not the code-grep view.
 */
export const detectToolType = (label: string, toolName?: string): ToolType => {
  const lower = label.toLowerCase()
  const toolNameLower = toolName?.toLowerCase() ?? ''

  if (isMcpTool(toolName)) return 'mcp'

  if (toolNameLower.includes('todo') || toolNameLower === 'codexplan' || (toolNameLower.includes('task') && toolNameLower.includes('update'))) return 'todos'

  if (toolNameLower.includes('semsearch') || toolNameLower.includes('codebasesearch')) return 'semantic-search'

  // Web search check must come BEFORE the generic "searching" substring, otherwise
  // OpenCode's `web_search` (label "Searching web") routes to GrepView instead.
  if (lower.includes('searching web') || toolNameLower.includes('websearch') || toolNameLower === 'web_search') return 'search'

  if (lower.includes('grepping') || lower.includes('grep') || lower.includes('searching') || toolNameLower.includes('grep')) return 'grep'

  if (toolNameLower.includes('readlints') || lower.includes('lints') || lower.includes('diagnostics')) return 'lints'

  if (lower.includes('reading') || lower.includes('read') || toolNameLower.includes('read')) return 'read'

  if (lower.includes('editing') || lower.includes('edit') || lower.includes('applying patch') || toolNameLower.includes('edit') || toolNameLower.includes('applypatch')) return 'edit'

  if (lower.includes('writing') || lower.includes('write') || toolNameLower.includes('write')) return 'write'

  if (lower.includes('listing') || lower.includes('list') || lower.includes('glob') || lower.includes('finding files') || toolNameLower.includes('glob') || toolNameLower.includes('ls')) return 'ls'

  if (
    lower.includes('running command') ||
    lower.includes('running subtask') ||
    lower.includes('running') ||
    lower.includes('getting output') ||
    lower.includes('killing process') ||
    toolNameLower.includes('terminal') ||
    toolNameLower.includes('bash') ||
    toolNameLower === 'shell' ||
    toolNameLower === 'exec' ||
    toolNameLower === 'run'
  ) return 'terminal'

  if (lower.includes('fetching') || lower.includes('browsing') || lower.includes('fetch') || toolNameLower.includes('browser') || toolNameLower.includes('webfetch')) return 'browser'

  // 'lsp' and 'question' OpenCode tools — route to read view as inline status.
  if (toolNameLower === 'lsp' || toolNameLower === 'question') return 'read'

  return 'unknown'
}

export function isCommandExecutionTool(item: ToolItem): boolean {
  const toolNameLower = item.toolName?.toLowerCase() ?? ''
  return item.toolName === 'CodexCommandExec' ||
    item.toolName === 'RadiusCommandExecution' ||
    item.tool?.protocol === 'bash' ||
    (item.tool?.kind === 'terminal' && Boolean(item.tool?.command)) ||
    toolNameLower === 'bash' ||
    toolNameLower === 'shell' ||
    toolNameLower.includes('commandexec')
}

export function detectToolTypeForItem(item: ToolItem): ToolType {
  if (item.tool?.protocol === 'mcp') return 'mcp'
  if (item.tool?.protocol === 'web') {
    return item.tool.kind === 'browser' ? 'browser' : 'search'
  }

  switch (item.tool?.kind) {
    case 'grep':
      return 'grep'
    case 'search':
      return 'grep'
    case 'read':
      return 'read'
    case 'edit':
      return 'edit'
    case 'write':
      return 'write'
    case 'ls':
      return 'ls'
    case 'terminal':
      return 'terminal'
    case 'browser':
      return 'browser'
    case 'todos':
      return 'todos'
    case 'skill':
      return 'skill'
    // Row-semantics kinds route to dedicated renderers before this dispatch
    // runs (ToolEventRenderer checks them first); these cases only satisfy
    // exhaustiveness for items that somehow reach the generic path.
    case 'subagent':
    case 'compaction':
    case 'plan':
    case 'question':
      return 'unknown'
    case 'unknown':
    case undefined:
      return detectToolType(item.label, item.toolName)
  }
}

// ----------------------------------------------------------------------------
// Bash explore detection
// ----------------------------------------------------------------------------
//
// Some bash commands are exploratory (ls, find, cat, etc.). We re-export the
// core `isBashExploreCommand` / `isExploreTask` from chat-core so the moved
// views can keep their existing imports working.
export { isBashExploreCommand, isExploreTask } from '@inspector/chat-core'

// ----------------------------------------------------------------------------
// MCP result content parsing (text + images)
// ----------------------------------------------------------------------------

const SCREENSHOT_REF_PREFIX = '__INSPECTOR_IMG_REF__:'

export function parseScreenshotRef(rawText: string): { refId: string | null; remainder: string | null } {
  if (!rawText.startsWith(SCREENSHOT_REF_PREFIX)) return { refId: null, remainder: rawText }
  const refAndRest = rawText.slice(SCREENSHOT_REF_PREFIX.length)
  const match = refAndRest.match(/^([^\s]+)([\s\S]*)$/)
  if (!match) return { refId: null, remainder: rawText }
  const refId = match[1] ?? null
  const remainderRaw = match[2] ?? ''
  const remainder = remainderRaw.trim().length > 0 ? remainderRaw.trim() : null
  return { refId, remainder }
}

export function extractMcpResultContent(result: unknown): {
  text: string
  images: Array<{ data: string; mimeType: string }>
  screenshotRefs: string[]
} {
  if (!result) return { text: '', images: [], screenshotRefs: [] }

  const images: Array<{ data: string; mimeType: string }> = []
  const refs: string[] = []
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const r = result as Record<string, any>

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const extractFromContentArray = (contentArray: any[]) => {
    return contentArray
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .map((item: any) => {
        if (item.type === 'text' && item.text) {
          if (typeof item.text === 'string' && item.text.startsWith(SCREENSHOT_REF_PREFIX)) {
            const { refId, remainder } = parseScreenshotRef(item.text)
            if (refId) refs.push(refId)
            return remainder
          }
          return item.text
        }
        if (item.type === 'resource') return `[Resource: ${item.resource?.uri ?? item.uri ?? 'unknown'}]`
        if (item.type === 'image' && item.data) {
          // Image bytes may have been filed to disk at ingestion and replaced
          // with a ref; collect the ref so the host can resolve it on demand
          // instead of rendering the (non-base64) ref string as a broken image.
          if (typeof item.data === 'string' && item.data.startsWith(SCREENSHOT_REF_PREFIX)) {
            const { refId } = parseScreenshotRef(item.data)
            if (refId) refs.push(refId)
            return null
          }
          images.push({ data: item.data, mimeType: item.mimeType ?? 'image/png' })
          return null
        }
        return ''
      })
      .filter(Boolean)
      .join('\n')
  }

  let text = ''

  if (Array.isArray(r.success)) {
    text = extractFromContentArray(r.success)
  } else if (r.success && typeof r.success === 'object' && Array.isArray(r.success.content)) {
    text = extractFromContentArray(r.success.content)
  } else if (Array.isArray(r.content)) {
    text = extractFromContentArray(r.content)
  } else if (typeof result === 'string') {
    if (result.startsWith(SCREENSHOT_REF_PREFIX)) {
      const { refId, remainder } = parseScreenshotRef(result)
      if (refId) refs.push(refId)
      if (remainder) text = remainder
    } else {
      text = result
    }
  } else if (r.text) {
    text = r.text
  } else if (r.message) {
    text = r.message
  } else if (r.stdout) {
    text = r.stdout
  }

  // Native harness failures use the shared { error } result envelope rather
  // than MCP content blocks. Preserve their reason alongside any tool output.
  const errorText = typeof r.error === 'string'
    ? r.error
    : typeof r.error?.message === 'string' ? r.error.message : ''
  if (errorText) text = text ? `${errorText}\n${text}` : errorText

  return { text, images, screenshotRefs: refs }
}
