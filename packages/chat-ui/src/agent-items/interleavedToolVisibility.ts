import type { ToolItem } from '@inspector/chat-core'
import { isMcpTool, shellArgPath } from '@inspector/chat-core'
import { getBrowserHarnessPresentationToolName } from '@inspector/chat-core/agent/browser-harness'
import { mergeToolResultDetails } from '../helpers/toolViewUtils'

function startedWriteOrEditPath(item: ToolItem): string {
  const payload = item.payload && typeof item.payload === 'object'
    ? item.payload as Record<string, unknown>
    : {}
  const result = payload.result && typeof payload.result === 'object'
    ? payload.result as Record<string, unknown>
    : {}
  const mergedSuccess = mergeToolResultDetails(result.success)
  const success = mergedSuccess && typeof mergedSuccess === 'object'
    ? mergedSuccess as Record<string, unknown>
    : {}
  const args = payload.args && typeof payload.args === 'object'
    ? payload.args as Record<string, unknown>
    : {}
  return shellArgPath(success) || shellArgPath(args) || ''
}

export function isInterleavedToolVisible(tool: ToolItem): boolean {
  // Claude's ToolSearch only materializes deferred tool definitions. It is
  // provider bookkeeping, not user-visible work, and has no shell command or
  // meaningful output to display. Keep this guard for persisted older events.
  if (tool.toolName?.toLowerCase() === 'toolsearch') return false
  if (tool.status === 'started' || tool.status === 'streaming') {
    const toolName = tool.toolName?.toLowerCase() ?? ''
    if (tool.tool?.protocol === 'mcp' || isMcpTool(tool.toolName)) return true
    if (getBrowserHarnessPresentationToolName(tool)) return true
    // Older Claude streams can include a start event before the path arrives.
    if (tool.toolName === 'Write' || tool.toolName === 'Edit') return Boolean(startedWriteOrEditPath(tool))
    if (tool.tool?.kind === 'edit' || tool.tool?.kind === 'write' || /(?:edit|write|patch|filechange)/.test(toolName)) return true
    const payload = tool.payload as Record<string, unknown> | undefined
    const args = payload?.args as Record<string, unknown> | undefined
    // WebFetch has no shell command and may produce no incremental output.
    // Its URL is already enough to render the real fetching target.
    if (toolName === 'webfetch' && typeof args?.url === 'string' && args.url.trim()) return true
    const command = args?.command || (args as { cmd?: unknown })?.cmd || ''
    const streamingOutput = (payload as { streamingOutput?: unknown })?.streamingOutput || ''
    if (!command && !streamingOutput) return false
  }
  return true
}
