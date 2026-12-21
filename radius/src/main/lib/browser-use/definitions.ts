import { createBrowserImportTools } from './import-tools.ts'
import type { RadiusAgentHostBrowserHarnessContext } from '@shared/agent-runtime/agent-host-contracts'
import { toolText } from './redaction.ts'
import { createBrowserHarnessRpcExecutor, type BrowserHarnessRpcEndpoint } from './rpc.ts'
import {
  createBrowserHarnessToolDefinitions,
  createFigmaBrowserToolDefinitions,
} from './tool-factory.ts'
import type { ToolDefinition, ToolResult, ToolResultContent } from './types.ts'
import { createChatInspectorTools } from './inspector-tools'

export function createRadiusBrowserToolDefinitions(
  context: RadiusAgentHostBrowserHarnessContext,
  { rpc }: { rpc?: BrowserHarnessRpcEndpoint },
): ToolDefinition[] {
  const executor = rpc
    ? createBrowserHarnessRpcExecutor(rpc, () => ({ ...context }))
    : async () => { throw new Error('Browser tools require a connected Radius desktop.') }
  return [
    ...createBrowserHarnessToolDefinitions(executor),
    ...createFigmaBrowserToolDefinitions(executor),
    ...createBrowserImportTools(executor),
    ...createChatInspectorTools(executor),
  ]
}

export function imageUrlFromToolContent(content: ToolResultContent): string | null {
  if (
    content.type !== 'image' ||
    typeof content.mimeType !== 'string' ||
    typeof content.data !== 'string' ||
    !content.mimeType.startsWith('image/') ||
    !content.data.trim()
  ) {
    return null
  }
  if (/^data:/i.test(content.data)) return content.data
  return `data:${content.mimeType};base64,${content.data}`
}

export function textFromToolResult(result: ToolResult): string {
  const text = (result.content ?? [])
    .filter((content): content is ToolResultContent & { type: 'text'; text: string } =>
      content.type === 'text' && typeof content.text === 'string',
    )
    .map((content) => content.text)
    .join('\n')
    .trim()
  return text || toolText(result.details ?? result)
}
