// @vitest-environment jsdom

import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@lobehub/icons', () => ({ Claude: () => null }))

import type { AgentRunEntry, ReadSubagents } from '@inspector/chat-core'
import { ChatScrollableTranscript } from '../ChatScrollableTranscript'
import { CodexSubagentWorkspace } from '../../tools/Subagent/SubagentWorkspace'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('bottom-pinning when subagent summary inset toggles asynchronously', () => {
  let container: HTMLDivElement
  let root: Root
  let scrollTopValue = 0

  const users = [{ key: 'user-0', turnIndex: 0, messageIndex: 0, text: 'List repo files with a subagent' }]
  const runs: AgentRunEntry[] = [{
    key: 'run-0',
    runId: 'run-0',
    turnIndex: 0,
    items: [
      { kind: 'assistant', key: 'answer-0', runId: 'run-0', segmentId: 'answer-0', text: 'Done listing files.', isFinal: true },
    ],
  }]
  const renderUser = (entry: typeof users[number]) => <p>{entry.text}</p>
  const renderAgent = (item: AgentRunEntry['items'][number]) => <p>{'text' in item ? item.text : ''}</p>

  const completedAgent = {
    threadId: 'child-1',
    name: 'Repo scanner',
    agentPath: '/root/repo_scanner',
    status: 'completed' as const,
    model: 'gpt-6-astra',
    reasoningEffort: 'low',
    updatedAt: 1000,
  }

  function installScrollMetrics(scroll: HTMLElement, parent: HTMLElement) {
    const getScrollHeight = () => (parent.hasAttribute('data-has-subagent-summary') ? 1048 : 1000)
    const clientHeight = 400
    Object.defineProperty(scroll, 'clientHeight', { configurable: true, get: () => clientHeight })
    Object.defineProperty(scroll, 'scrollHeight', { configurable: true, get: getScrollHeight })
    Object.defineProperty(scroll, 'scrollTop', {
      configurable: true,
      get: () => scrollTopValue,
      set: (next: number) => {
        const max = Math.max(0, getScrollHeight() - clientHeight)
        scrollTopValue = Math.max(0, Math.min(next, max))
      },
    })
  }

  beforeEach(() => {
    scrollTopValue = 0
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      cb(0)
      return 1
    })
    vi.stubGlobal('cancelAnimationFrame', () => {})
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('keeps a bottom-pinned non-streaming transcript at the bottom when delayed read() reveals subagents', async () => {
    let resolveRead!: (value: Awaited<ReturnType<ReadSubagents>>) => void
    const read: ReadSubagents = vi.fn(() => new Promise(resolve => { resolveRead = resolve }))

    await act(async () => {
      root.render(
        <CodexSubagentWorkspace conversationId="chat-1" runs={runs} isStreaming={false} read={read}>
          <ChatScrollableTranscript
            userMessageEntries={users}
            agentRunEntries={runs}
            renderUserMessage={renderUser}
            renderAgentItem={renderAgent}
            scrollToBottomOnMount
            suppressEmptyState
          />
        </CodexSubagentWorkspace>,
      )
    })

    const parent = container.querySelector<HTMLElement>('.codex-subagent-parent')!
    const scroll = container.querySelector<HTMLElement>('[data-streaming-style-part="chat-scroll-container"]')!
    installScrollMetrics(scroll, parent)
    // Simulate resting pinned at the bottom before delayed read() settles.
    scroll.scrollTop = 600
    expect(parent.hasAttribute('data-has-subagent-summary')).toBe(false)
    expect(scroll.scrollHeight - scroll.clientHeight).toBe(600)
    expect(scroll.scrollTop).toBe(600)

    await act(async () => {
      resolveRead({ ok: true, agents: [completedAgent] })
      await Promise.resolve()
    })

    expect(parent.getAttribute('data-has-subagent-summary')).toBe('true')
    expect(scroll.scrollHeight).toBe(1048)
    // Must advance from 600 to 648 instead of stopping 48px short of the bottom.
    expect(scroll.scrollTop).toBe(648)
  })

  it('does not snap a scrolled-up reader to the bottom when delayed read() reveals subagents', async () => {
    let resolveRead!: (value: Awaited<ReturnType<ReadSubagents>>) => void
    const read: ReadSubagents = vi.fn(() => new Promise(resolve => { resolveRead = resolve }))

    await act(async () => {
      root.render(
        <CodexSubagentWorkspace conversationId="chat-2" runs={runs} isStreaming={false} read={read}>
          <ChatScrollableTranscript
            userMessageEntries={users}
            agentRunEntries={runs}
            renderUserMessage={renderUser}
            renderAgentItem={renderAgent}
            scrollToBottomOnMount
            suppressEmptyState
          />
        </CodexSubagentWorkspace>,
      )
    })

    const parent = container.querySelector<HTMLElement>('.codex-subagent-parent')!
    const scroll = container.querySelector<HTMLElement>('[data-streaming-style-part="chat-scroll-container"]')!
    installScrollMetrics(scroll, parent)

    // User scrolls up to read earlier messages, detaching follow mode.
    await act(async () => {
      scroll.scrollTop = 200
      scroll.dispatchEvent(new Event('scroll'))
    })
    expect(scroll.scrollTop).toBe(200)

    await act(async () => {
      resolveRead({ ok: true, agents: [completedAgent] })
      await Promise.resolve()
    })

    expect(parent.getAttribute('data-has-subagent-summary')).toBe('true')
    expect(scroll.scrollTop).toBe(200)
  })
})
