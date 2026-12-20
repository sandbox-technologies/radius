// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
vi.mock('@lobehub/icons', () => ({ Claude: () => null }))
// chat-ui resolves its own copy; the bare id above doesn't reach it from here.
vi.mock('../../../packages/chat-ui/node_modules/@lobehub/icons', () => ({ Claude: () => null }))
import { RadiusAgentEventReducer, type ToolItem } from '@inspector/chat-core'
import { createCanonicalRadiusAgentEvent, projectCanonicalRadiusEventToAgentEvents } from '@inspector/chat-core/agent/canonical-radius-events'
import { CodexCanonicalEventNormalizer } from '../../src/main/lib/codex/codex-canonical-events'
import { SubagentTool } from '../../../packages/chat-ui/src/tools/Subagent/Container'
import { CompactionTool } from '../../../packages/chat-ui/src/tools/Compaction/Container'
import { CommandOutputArchive } from '../../../packages/chat-ui/src/tools/CommandOutputArchive'
import { CodexReadTool } from '../../../packages/chat-ui/src/tools/CodexRead/Container'
import { CodexSearchTool } from '../../../packages/chat-ui/src/tools/CodexSearch/Container'
import { CodexLsTool } from '../../../packages/chat-ui/src/tools/CodexLs/Container'
import { StandaloneCommandRow } from '../../../packages/chat-ui/src/agent-items/StandaloneCommandRow'
import { ToolHostProvider } from '../../../packages/chat-ui/src/tools/ToolHostContext'
import { SharedAgentItemRenderer } from '../../../packages/chat-ui/src/agent-items/SharedAgentItemRenderer'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it('renders real normalized subagent metadata, compaction lifecycle and incomplete guidance', async () => {
  const normalizer = new CodexCanonicalEventNormalizer('r')
  const reducer = new RadiusAgentEventReducer()
  let seq = 0
  const ingest = (method: string, params: Record<string, unknown>) => {
    reducer.apply(normalizer.normalize({ method, params }).map((event) => createCanonicalRadiusAgentEvent({
      ...event, conversationId: 'chat', turnId: 'turn', runId: 'r', seq: ++seq,
    })))
  }
  const container = document.createElement('div')
  const root = createRoot(container)
  const render = async (isStreaming: boolean) => act(async () => root.render(
    <ToolHostProvider value={{ isGlobalStreaming: isStreaming, pendingMcpToolCalls: [] }}>
      {reducer.getState().agentItems.map((item) => item.kind === 'tool'
        ? item.tool?.kind === 'compaction'
          ? <CompactionTool key={item.key} item={item} payload={item.payload} />
          : <SubagentTool key={item.key} item={item} payload={item.payload} />
        : <SharedAgentItemRenderer key={item.key} item={item} isStreaming={isStreaming} />)}
    </ToolHostProvider>,
  ))
  try {
    ingest('item/completed', { item: { type: 'subAgentActivity', id: 'child-start', kind: 'started',
      agentThreadId: 'child', agentPath: '/root/check', model: 'gpt-6.1-terra', reasoningEffort: 'high' } })
    ingest('item/started', { item: { type: 'contextCompaction', id: 'compact' } })
    await render(true)
    expect(container.textContent).toContain('Checkstarted working')
    expect(container.textContent).not.toContain('gpt-6.1-terra')
    expect(container.querySelector('[data-state="active"]')).not.toBeNull()
    ingest('item/completed', { item: { type: 'contextCompaction', id: 'compact' } })
    await render(true)
    expect(container.textContent).toContain('Compacted context')
    ingest('item/started', { item: { type: 'contextCompaction', id: 'compact-2' } })
    ingest('error', { willRetry: false, error: { message: 'Incomplete response returned, reason: max_output_tokens' } })
    ingest('turn/completed', { turn: { id: 'turn', status: 'failed' } })
    await render(false)
    expect(container.textContent).toContain('Context compaction failed')
    expect(container.textContent).toContain('Response reached its output limit')
    expect(container.textContent).toContain('Send “Continue”')
    expect(container.querySelector('[data-streaming-style-part="agent-error-payload"]')).toBeNull()
  } finally { act(() => root.unmount()) }
})

it.each([
  { type: 'read', command: 'cat example.txt', path: 'example.txt', View: CodexReadTool },
  { type: 'search', command: 'rg needle .', query: 'needle', path: '.', View: CodexSearchTool },
  { type: 'listFiles', command: 'ls .', path: '.', View: CodexLsTool },
])('opens saved output beside the $type command view', async ({ View, ...action }) => {
  const normalizer = new CodexCanonicalEventNormalizer('r')
  const [event] = normalizer.normalize({ method: 'item/completed', params: { item: {
    type: 'commandExecution', id: 'exec', command: action.command, commandActions: [action],
    aggregatedOutput: 'hello\n', status: 'completed', exitCode: 0,
  } } })
  const reducer = new RadiusAgentEventReducer()
  reducer.apply([createCanonicalRadiusAgentEvent({ ...event, conversationId: 'chat', turnId: 'turn', runId: 'r', seq: 1 })])
  const tool = reducer.getState().agentItems.flatMap((item) => item.kind === 'interleaved-explore' ? item.items : [item])
    .find((item) => item.kind === 'tool') as ToolItem
  expect(tool).toBeDefined()
  const container = document.createElement('div')
  const root = createRoot(container)
  const openInEditor = vi.fn()
  const archivePath = '/private/output.txt'
  const payload = { args: event.payload.args as Record<string, unknown>,
    result: { success: { stdout: 'hello\n', outputArchive: { path: archivePath, bytes: 100_000 } } } }
  try {
    await act(async () => root.render(<ToolHostProvider value={{ isGlobalStreaming: false, approvalMode: 'run_everything', pendingMcpToolCalls: [], openInEditor }}>
      <View item={tool} payload={payload} /><CommandOutputArchive payload={payload} />
    </ToolHostProvider>))
    const button = [...container.querySelectorAll('button')].find((entry) => entry.textContent?.includes('Open saved output'))!
    expect(button).toBeDefined()
    await act(async () => button.click())
    expect(openInEditor).toHaveBeenCalledWith(archivePath)
  } finally { act(() => root.unmount()) }
})


it('opens saved output from the panel of a command that renders on its own', async () => {
  const normalizer = new CodexCanonicalEventNormalizer('r')
  const [event] = normalizer.normalize({ method: 'item/completed', params: { item: {
    type: 'commandExecution', id: 'exec', command: 'echo hello', commandActions: [{ type: 'unknown', command: 'echo hello' }],
    aggregatedOutput: 'hello\n', status: 'completed', exitCode: 0,
  } } })
  const reducer = new RadiusAgentEventReducer()
  reducer.apply([createCanonicalRadiusAgentEvent({ ...event, conversationId: 'chat', turnId: 'turn', runId: 'r', seq: 1 })])
  const tool = reducer.getState().agentItems.flatMap((item) => item.kind === 'interleaved-explore' ? item.items : [item])
    .find((item) => item.kind === 'tool') as ToolItem
  const archivePath = '/private/output.txt'
  const standalone: ToolItem = { ...tool, payload: { args: event.payload.args as Record<string, unknown>,
    result: { success: { stdout: 'hello\n', outputArchive: { path: archivePath, bytes: 100_000 } } } } }
  const container = document.createElement('div')
  const root = createRoot(container)
  const openInEditor = vi.fn()
  try {
    await act(async () => root.render(<ToolHostProvider value={{ isGlobalStreaming: false, approvalMode: 'run_everything', pendingMcpToolCalls: [], openInEditor }}>
      <StandaloneCommandRow item={standalone} isStreaming={false} />
    </ToolHostProvider>))
    const row = container.querySelector('button[aria-expanded]') as HTMLButtonElement
    expect(row.textContent).toBe('Ran 1 command')
    expect(row.getAttribute('aria-expanded')).toBe('false')
    await act(async () => row.click())
    expect(row.getAttribute('aria-expanded')).toBe('true')
    expect(container.textContent).toContain('$ echo hello')
    const button = [...container.querySelectorAll('button')].find((entry) => entry.textContent?.includes('Open saved output'))!
    expect(button).toBeDefined()
    await act(async () => button.click())
    expect(openInEditor).toHaveBeenCalledWith(archivePath)
  } finally { act(() => root.unmount()) }
})

it('hides native bookkeeping during canonical projection but retains failures', () => {
  const event = createCanonicalRadiusAgentEvent({ conversationId: 'chat', turnId: 'turn', runId: 'run', seq: 1,
    kind: 'tool.completed', status: 'completed', payload: { toolName: 'CodexCollabAgent', toolId: 'wait', args: {}, result: { success: {} } } })
  expect(projectCanonicalRadiusEventToAgentEvents(event)).toEqual([])
  expect(projectCanonicalRadiusEventToAgentEvents({ ...event, status: 'failed', payload: { ...event.payload, result: { error: { message: 'Agent unavailable' } } } })).not.toEqual([])
  expect(projectCanonicalRadiusEventToAgentEvents({ ...event, status: 'cancelled' })).not.toEqual([])
  expect(projectCanonicalRadiusEventToAgentEvents({ ...event, payload: { toolName: 'CodexSubagentActivity', args: { agentThreadId: 'child', activity: 'interacted' } } })).toEqual([])
})
