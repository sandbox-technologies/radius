// @vitest-environment jsdom

import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { InterleavedExploreItem, ToolItem } from '@inspector/chat-core'

vi.mock('@lobehub/icons', () => ({ Claude: () => null }))

import { ToolHostProvider } from '../../tools/ToolHostContext'
import { SharedInterleavedExploreView } from '../SharedInterleavedExploreView'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true

// A command whose arguments have not streamed yet: nothing is known about it,
// so it cannot be classified or titled.
function unclassifiedTool(): ToolItem {
  return {
    kind: 'tool',
    key: 'tool-1',
    runId: 'run-1',
    callId: 'call-1',
    label: '',
    status: 'started',
    toolName: 'CodexCommandExec',
    tool: { kind: 'terminal', protocol: 'bash', isExploreLike: true },
    payload: { args: {} },
  }
}

const REASONING = 'Secret chain of thought about the repository layout'

function group(items: InterleavedExploreItem['items'], isActive: boolean): InterleavedExploreItem {
  return { kind: 'interleaved-explore', key: 'work-1', runId: 'run-1', isActive, items }
}

const thinking = { kind: 'thinking-segment', key: 'ts-1', text: REASONING } as InterleavedExploreItem['items'][number]

describe('SharedInterleavedExploreView with nothing to say yet', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  async function render(item: InterleavedExploreItem, isStreaming: boolean) {
    await act(async () => {
      root.render(
        <ToolHostProvider value={{ isGlobalStreaming: isStreaming, pendingMcpToolCalls: [], approvalMode: 'run_everything' }}>
          <SharedInterleavedExploreView item={item} isStreaming={isStreaming} />
        </ToolHostProvider>,
      )
    })
  }

  it('renders nothing — not a bare activity icon — for a group whose tools are not classified yet', async () => {
    await render(group([unclassifiedTool()], true), true)
    expect(container.innerHTML).toBe('')
  })

  it('renders nothing for reasoning-only or unclassified-tool groups so ChatAgentMessage owns single-source Thinking', async () => {
    await render(group([thinking, unclassifiedTool()], true), true)
    expect(container.innerHTML).toBe('')
    expect(container.textContent).not.toContain(REASONING)

    await render(group([thinking], true), true)
    expect(container.innerHTML).toBe('')
    expect(container.querySelector('details, summary, button')).toBeNull()

    await render(group([thinking], false), false)
    expect(container.innerHTML).toBe('', 'finished reasoning leaves no persisted Thought row')
  })
})
