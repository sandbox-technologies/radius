// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { collectCodexSubagents, type AgentRunEntry, type ToolItem } from '@inspector/chat-core'
vi.mock('@lobehub/icons', () => ({ Claude: () => null }))
vi.mock('../../../packages/chat-ui/src/tools/brandMarks', () => ({ brandMarkFor: () => () => null }))
vi.mock('../../../packages/chat-ui/src/shells/ChatScrollableTranscript', () => ({ ChatScrollableTranscript: ({ agentRunEntries }: { agentRunEntries: AgentRunEntry[] }) => <div data-child-transcript>{JSON.stringify(agentRunEntries)}</div> }))
vi.mock('../../../packages/chat-ui/src/agent-items/SharedStreamingAgentItemRenderer', () => ({ SharedStreamingAgentItemRenderer: () => null }))
vi.mock('../../../packages/chat-ui/src/tools/ToolEventRenderer', () => ({ ToolEventRenderer: () => null }))
import { CodexSubagentWorkspace } from '../../../packages/chat-ui/src/tools/Subagent/SubagentWorkspace'
import { formatSubagentModel } from '../../../packages/chat-ui/src/tools/Subagent/SubagentWorkspace'
import { SubagentTool } from '../../../packages/chat-ui/src/tools/Subagent/Container'
;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const receipt = (activity: string, id = 'child'): ToolItem => ({ key: activity, kind: 'tool', runId: 'r', callId: activity, status: 'completed',
  label: 'Old technical label gpt-6-astra low', toolName: 'CodexSubagentActivity', completedAtMs: 1000,
  payload: { args: { activity, agentThreadId: id, agentPath: '/root/output_check', resolvedModel: 'gpt-6-astra', resolvedReasoningEffort: 'low' } } })
const run = (items: ToolItem[]): AgentRunEntry => ({ key: 'r', runId: 'r', turnIndex: 0, items })

it('hands a selected child to the normal chat adapter without bespoke headers or an event pane', async () => {
  const container = document.createElement('div'); const root = createRoot(container)
  const summary = collectCodexSubagents([run([receipt('completed')])])[0]
  const detail = { ...summary, runs: [run([receipt('completed')])] }
  const renderDetail = vi.fn(child => <div data-host-chat>{child.threadId}</div>)
  try {
    await act(async () => root.render(<CodexSubagentWorkspace conversationId="parent" runs={[]} isStreaming={false}
      read={async () => ({ ok: true, agents: [summary], detail })} page={{ threadId: 'child' }} renderDetail={renderDetail} />))
    expect(renderDetail).toHaveBeenCalledWith(detail)
    expect(container.querySelector('[data-host-chat]')?.textContent).toBe('child')
    expect(container.querySelector('.codex-subagent-detail-header')).toBeNull()
    expect(container.querySelector('.codex-subagent-pane-header')).toBeNull()
    expect(container.querySelector('[data-child-transcript]')).toBeNull()
  } finally { await act(async () => root.unmount()) }
})

it('keeps the child composer mounted through a failed poll and disables sends until recovery', async () => {
  vi.useFakeTimers()
  const container = document.createElement('div'); const root = createRoot(container)
  const summary = collectCodexSubagents([run([receipt('completed')])])[0]
  const detail = { ...summary, runs: [run([receipt('completed')])], messaging: { supported: true } }
  const read = vi.fn(async () => ({ ok: true, agents: [summary], detail }))
  try {
    await act(async () => root.render(<CodexSubagentWorkspace conversationId="parent" runs={[]} isStreaming={false}
      read={read} page={{ threadId: 'child' }} renderDetail={child => <div>
        <input defaultValue="Keep child draft" /><button data-send disabled={!child.messaging?.supported}>Send</button>
      </div>} />))
    const input = container.querySelector('input')
    read.mockRejectedValueOnce(new Error('Temporary failure'))
    await act(async () => vi.advanceTimersByTimeAsync(1000))
    expect(container.querySelector('input')).toBe(input)
    expect(input?.value).toBe('Keep child draft')
    expect(container.querySelector<HTMLButtonElement>('[data-send]')?.disabled).toBe(true)
    await act(async () => vi.advanceTimersByTimeAsync(1000))
    expect(container.querySelector('input')).toBe(input)
    expect(container.querySelector<HTMLButtonElement>('[data-send]')?.disabled).toBe(false)
  } finally { await act(async () => root.unmount()); vi.useRealTimers() }
})

it('keeps a new surface mounted through first acceptance without reading an unbound conversation', async () => {
  const container = document.createElement('div'); const root = createRoot(container)
  document.body.appendChild(container)
  const read = vi.fn(async () => ({ ok: true, agents: [] }))
  const render = (conversationId: string | null) => <CodexSubagentWorkspace conversationId={conversationId} runs={[]} isStreaming read={read}>
    <input defaultValue="Later draft" />
  </CodexSubagentWorkspace>
  try {
    await act(async () => root.render(render(null)))
    expect(read).not.toHaveBeenCalled()
    const input = container.querySelector('input')!
    input.focus()
    input.setSelectionRange(3, 5)
    await act(async () => root.render(render('accepted')))
    expect(read).toHaveBeenLastCalledWith({ conversationId: 'accepted' })
    expect(container.querySelector('input')).toBe(input)
    expect(document.activeElement).toBe(input)
    expect(input.value).toBe('Later draft')
    expect([input.selectionStart, input.selectionEnd]).toEqual([3, 5])
  } finally { await act(async () => root.unmount()); container.remove() }
})

it('clears subagent selection on conversation switches without remounting the parent', async () => {
  const container = document.createElement('div'); const root = createRoot(container)
  const item = receipt('completed')
  const read = vi.fn(async () => ({ ok: true, agents: collectCodexSubagents([run([item])]) }))
  const render = (conversationId: string) => <CodexSubagentWorkspace conversationId={conversationId} runs={[run([item])]} isStreaming={false} read={read}>
    <input defaultValue="Parent" /><SubagentTool item={item} payload={item.payload} />
  </CodexSubagentWorkspace>
  try {
    await act(async () => root.render(render('first')))
    const input = container.querySelector('input')
    await act(async () => (container.querySelector('[aria-label="Open subagents"]') as HTMLButtonElement).click())
    expect(container.querySelector('[aria-label="Subagents"]')).not.toBeNull()
    await act(async () => root.render(render('second')))
    expect(container.querySelector('[aria-label="Subagents"]')).toBeNull()
    await act(async () => root.render(render('first')))
    expect(container.querySelector('[aria-label="Subagents"]')).toBeNull()
    expect(container.querySelector('input')).toBe(input)
  } finally { await act(async () => root.unmount()) }
})

it('Claude lifecycle rows open the same native split workspace with names, avatars and resolved metadata', async () => {
  const container = document.createElement('div'); const root = createRoot(container)
  const item: ToolItem = { ...receipt('completed', 'claude:session:child'), toolName: 'ClaudeSubagentActivity',
    payload: { args: { activity: 'completed', agentThreadId: 'claude:session:child', agentPath: 'child',
      displayName: 'Review UI', agentType: 'general-purpose', resolvedModel: 'claude-haiku-5-5' } } }
  const agents = collectCodexSubagents([run([item])])
  const read = vi.fn(async () => ({ ok: true, agents }))
  const onOpen = vi.fn()
  try {
    await act(async () => root.render(<CodexSubagentWorkspace conversationId="chat" runs={[run([item])]} isStreaming={false} read={read} onOpen={onOpen}>
      <input defaultValue="Parent draft" /><SubagentTool item={item} payload={item.payload} />
    </CodexSubagentWorkspace>))
    const input = container.querySelector('input')
    const row = container.querySelector('[data-subagent-provider="claude-code"]')!
    expect(row.textContent).toBe('Review UIfinished')
    expect(row.querySelector('svg')).not.toBeNull()
    await act(async () => (row.querySelector('button') as HTMLButtonElement).click())
    expect(onOpen).toHaveBeenCalledWith('claude:session:child', 'Review UI')
    expect(container.querySelector('input')).toBe(input)
    expect(input?.value).toBe('Parent draft')
    expect(formatSubagentModel(agents[0].model)).toBe('Claude Haiku 5.5')
    await act(async () => root.render(<CodexSubagentWorkspace conversationId="chat" runs={[]} isStreaming={false} read={read} page={{ threadId: 'claude:session:child' }} />))
    expect(container.textContent).toContain('general-purpose · Claude Haiku 5.5')
  } finally { await act(async () => root.unmount()) }
})

it('opens native split tabs from rows and overview without mounting an inline pane or changing the draft', async () => {
  const container = document.createElement('div'); const root = createRoot(container)
  const item = receipt('completed')
  const onOpen = vi.fn()
  const read = async () => ({ ok: true, agents: collectCodexSubagents([run([item])]) })
  try {
    await act(async () => root.render(<CodexSubagentWorkspace conversationId="chat" runs={[run([item])]} isStreaming={false} read={read} onOpen={onOpen}>
      <input defaultValue="Keep my draft" /><SubagentTool item={item} payload={item.payload} />
    </CodexSubagentWorkspace>))
    const draft = container.querySelector('input')
    await act(async () => (container.querySelector('[aria-label="Open subagent Output check"]') as HTMLButtonElement).click())
    expect(onOpen).toHaveBeenLastCalledWith('child', 'Output check')
    await act(async () => (container.querySelector('[aria-label="Open subagents"]') as HTMLButtonElement).click())
    expect(onOpen).toHaveBeenLastCalledWith(null, undefined)
    expect(container.querySelector('[aria-label="Subagents"]')).toBeNull()
    expect(container.querySelector('input')).toBe(draft)
    expect(draft?.value).toBe('Keep my draft')
  } finally { await act(async () => root.unmount()) }
})

it('renders a standalone child page without a parent composer or nested close control', async () => {
  const container = document.createElement('div'); const root = createRoot(container)
  const summary = collectCodexSubagents([run([receipt('completed')])])[0]
  const read = vi.fn(async () => ({ ok: true, agents: [summary], detail: { ...summary, runs: [run([receipt('completed')])] } }))
  const onBack = vi.fn()
  try {
    await act(async () => root.render(<CodexSubagentWorkspace conversationId="chat" runs={[]} isStreaming={false} read={read} page={{ threadId: 'child' }} onBack={onBack} />))
    expect(read).toHaveBeenLastCalledWith({ conversationId: 'chat', threadId: 'child' })
    expect(container.querySelector('[data-child-transcript]')).not.toBeNull()
    expect(container.querySelector('.codex-subagent-parent')).toBeNull()
    expect(container.querySelector('[aria-label="Close Subagents"]')).toBeNull()
    await act(async () => (container.querySelector('[aria-label="Back to subagents"]') as HTMLButtonElement).click())
    expect(onBack).toHaveBeenCalledOnce()
  } finally { await act(async () => root.unmount()) }
})

it.each(['child', null])('keeps standalone page %s current after completion and a transient read failure', async (threadId) => {
  vi.useFakeTimers()
  const container = document.createElement('div'); const root = createRoot(container)
  const summary = collectCodexSubagents([run([receipt('completed')])])[0]
  let result = { ok: true, agents: [summary], detail: { ...summary, runs: [run([receipt('completed')])] } }
  const read = vi.fn(async () => result)
  try {
    await act(async () => root.render(<CodexSubagentWorkspace conversationId="chat" runs={[]} isStreaming={false} read={read} page={{ threadId }} />))
    expect(read).toHaveBeenCalledTimes(1)
    read.mockRejectedValueOnce(new Error('Temporary read failure'))
    await act(async () => vi.advanceTimersByTimeAsync(1000))
    result = { ok: true, agents: [{ ...summary, status: 'running', updatedAt: 2000 }],
      detail: { ...summary, status: 'running', runs: [run([receipt('started', 'FOLLOW_UP_WORK')])] } }
    await act(async () => vi.advanceTimersByTimeAsync(1000))
    expect(read).toHaveBeenCalledTimes(3)
    expect(container.textContent).toContain(threadId ? 'FOLLOW_UP_WORK' : 'Active · 1')
    await act(async () => root.unmount())
    await act(async () => vi.advanceTimersByTimeAsync(3000))
    expect(read).toHaveBeenCalledTimes(3)
  } finally { await act(async () => root.unmount()); vi.useRealTimers() }
})

it('opens friendly native rows, active/done overview, and separate child transcript without remounting the parent', async () => {
  const container = document.createElement('div')
  const root = createRoot(container)
  const item = receipt('started')
  const read = vi.fn(async () => ({ ok: true, agents: [{ threadId: 'child', name: 'Output check', agentPath: '/root/output_check', status: 'completed' as const, model: 'gpt-6-astra', reasoningEffort: 'low', updatedAt: 1000 }],
    detail: { threadId: 'child', name: 'Output check', agentPath: '/root/output_check', status: 'completed' as const, model: 'gpt-6-astra', reasoningEffort: 'low', updatedAt: 1000,
      runs: [{ key: 'child-turn', runId: 'child-turn', turnIndex: 0, items: [{ kind: 'assistant' as const, key: 'a', segmentId: 'a', runId: 'child-turn', text: 'CHILD ANSWER', isFinal: true }] }] } }))
  try {
    await act(async () => root.render(<CodexSubagentWorkspace conversationId="chat" runs={[run([item])]} isStreaming={false} read={read}>
      <input aria-label="Parent draft" defaultValue="Keep my draft" /><SubagentTool item={item} payload={item.payload} />
    </CodexSubagentWorkspace>))
    const draft = container.querySelector('input')
    expect(container.textContent).toContain('Output checkstarted working')
    expect(container.textContent).not.toContain('Old technical label')
    expect(container.textContent).not.toContain('gpt-6-astra')
    await act(async () => (container.querySelector('[aria-label="Open subagent Output check"]') as HTMLButtonElement).click())
    expect(container.textContent).toContain('GPT-6 Astra · Light')
    expect(container.textContent).toContain('CHILD ANSWER')
    expect(container.querySelector('input')).toBe(draft)
    expect(read).toHaveBeenLastCalledWith({ conversationId: 'chat', threadId: 'child' })
    await act(async () => (container.querySelector('[aria-label="Back to subagents"]') as HTMLButtonElement).click())
    expect(container.textContent).toContain('Active · 0')
    expect(container.textContent).toContain('Done · 1')
    await act(async () => (container.querySelector('[aria-label="Close Subagents"]') as HTMLButtonElement).click())
    expect(container.querySelector('[aria-label="Subagents"]')).toBeNull()
    expect(container.querySelector('input')).toBe(draft)
  } finally { await act(async () => root.unmount()) }
})

it('messages do not restart a completed child and metadata survives later receipts', () => {
  const final = receipt('completed'); const message = receipt('interacted')
  ;(message.payload as { args: Record<string, unknown> }).args.resolvedModel = undefined
  const agents = collectCodexSubagents([run([receipt('started'), final, message])])
  expect(agents).toHaveLength(1)
  expect(agents[0].status).toBe('completed')
  expect(agents[0].model).toBe('gpt-6-astra')
})

it('ignores late history from a conversation that is no longer bound to this surface', async () => {
  const container = document.createElement('div'); const root = createRoot(container)
  let resolveOld: ((value: { ok: boolean; agents: ReturnType<typeof collectCodexSubagents> }) => void) | undefined
  const read = vi.fn(({ conversationId }: { conversationId: string }) => conversationId === 'old'
    ? new Promise<{ ok: boolean; agents: ReturnType<typeof collectCodexSubagents> }>(resolve => { resolveOld = resolve })
    : Promise.resolve({ ok: true, agents: [] }))
  try {
    await act(async () => root.render(<CodexSubagentWorkspace conversationId="old" runs={[]} isStreaming={false} read={read}><input /></CodexSubagentWorkspace>))
    await act(async () => root.render(<CodexSubagentWorkspace conversationId="new" runs={[]} isStreaming={false} read={read}><input /></CodexSubagentWorkspace>))
    await act(async () => resolveOld?.({ ok: true, agents: collectCodexSubagents([run([receipt('completed')])]) }))
    expect(container.textContent).not.toContain('Output check')
    expect(container.querySelector('[aria-label="Open subagents"]')).toBeNull()
  } finally { await act(async () => root.unmount()) }
})

it('hides successful native collaboration bookkeeping but preserves failed calls', async () => {
  const container = document.createElement('div'); const root = createRoot(container)
  const item: ToolItem = { ...receipt('started'), toolName: 'CodexCollabAgent', label: 'Wait for subagents', payload: { result: { success: {} } } }
  try {
    await act(async () => root.render(<SubagentTool item={item} payload={item.payload} />))
    expect(container.textContent).toBe('')
    const failed = { ...item, label: 'Wait for subagents failed', payload: { result: { error: 'failed' } } }
    await act(async () => root.render(<SubagentTool item={failed} payload={failed.payload} />))
    expect(container.textContent).toContain('failed')
  } finally { await act(async () => root.unmount()) }
})

it('matches desktop interruption and message receipts without counting stopped children as done', async () => {
  const container = document.createElement('div'); const root = createRoot(container)
  const items = [receipt('started'), receipt('interacted'), receipt('interrupted')]
  const read = async () => ({ ok: true, agents: collectCodexSubagents([run(items)]) })
  try {
    await act(async () => root.render(<CodexSubagentWorkspace conversationId="chat" runs={[run(items)]} isStreaming={false} read={read}>
      {items.map(item => <SubagentTool key={item.key} item={item} payload={item.payload} />)}
    </CodexSubagentWorkspace>))
    expect(container.querySelector('[data-codex-subagent-event="interacted"]')).toBeNull()
    expect(container.querySelector('[data-codex-subagent-event="interrupted"] button')).toBeNull()
    expect(container.querySelector('[data-codex-subagent-event="interrupted"]')?.textContent).toContain('was interrupted')
    expect(container.querySelector('[aria-label="Open subagents"]')).toBeNull()
    await act(async () => (container.querySelector('[aria-label="Open subagent Output check"]') as HTMLButtonElement).click())
    await act(async () => (container.querySelector('[aria-label="Back to subagents"]') as HTMLButtonElement).click())
    expect(container.textContent).toContain('Active · 0')
    expect(container.textContent).toContain('Done · 0')
  } finally { await act(async () => root.unmount()) }
})

it('reserves summary pill clearance inside the scroll container rather than outside the chat surface', async () => {
  const style = document.createElement('style')
  style.textContent = readFileSync(
    path.resolve(import.meta.dirname, '../../../packages/chat-ui/src/tools/Subagent/codex-subagents.css'),
    'utf8',
  )
  document.head.appendChild(style)
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const item = receipt('completed')
  const read = async () => ({ ok: true, agents: collectCodexSubagents([run([item])]) })
  try {
    await act(async () => root.render(
      <CodexSubagentWorkspace conversationId="chat" runs={[run([item])]} isStreaming={false} read={read}>
        <div data-chat-surface="">
          <div data-streaming-style-part="chat-scroll-container">First message</div>
        </div>
      </CodexSubagentWorkspace>,
    ))
    const parent = container.querySelector('.codex-subagent-parent') as HTMLElement
    const scrollContainer = container.querySelector('[data-streaming-style-part="chat-scroll-container"]') as HTMLElement
    expect(parent.getAttribute('data-has-subagent-summary')).toBe('true')
    expect(getComputedStyle(parent).paddingTop).not.toBe('48px')
    expect(getComputedStyle(scrollContainer).paddingTop).toBe('48px')

    await act(async () => root.render(
      <CodexSubagentWorkspace conversationId="empty" runs={[]} isStreaming={false} read={async () => ({ ok: true, agents: [] })}>
        <div data-chat-surface="">
          <div data-streaming-style-part="chat-scroll-container">First message</div>
        </div>
      </CodexSubagentWorkspace>,
    ))
    expect(parent.hasAttribute('data-has-subagent-summary')).toBe(false)
    expect(getComputedStyle(scrollContainer).paddingTop).not.toBe('48px')
  } finally {
    await act(async () => root.unmount())
    container.remove()
    style.remove()
  }
})
