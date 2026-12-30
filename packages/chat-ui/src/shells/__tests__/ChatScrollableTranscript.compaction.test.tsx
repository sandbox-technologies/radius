// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@lobehub/icons', () => ({ Claude: () => null }))

import {
  buildChatTurnRenderSource,
  buildChatTurnRenderManifest,
  buildChatTurnRestorationSource,
  isChatTurnRestorationSource,
  type AgentEventItem,
  type AgentRunEntry,
  type ToolItem,
} from '@inspector/chat-core'
import { ChatScrollableTranscript } from '../ChatScrollableTranscript'
import { buildChatTurnLayoutPlan } from '../chatTurnDeterministicLayout'
import { CompactionTool } from '../../tools/Compaction'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true

const START = Date.UTC(2026, 10, 24, 12)
const forms = ['system', 'PiCompaction', 'Compaction', 'CodexCompaction'] as const

function runWithCompaction(form: typeof forms[number], isStreaming: boolean): AgentRunEntry {
  const marker: AgentEventItem = form === 'system'
    ? { kind: 'system', key: 'compact', runId: 'run', level: 'info', display: 'status', message: '[compacted]' }
    : { kind: 'tool', key: 'compact', runId: 'run', callId: 'compact', toolName: form,
      tool: { kind: 'compaction' }, label: 'Compacted context', status: 'completed',
      startedAtMs: START + 3_000, completedAtMs: START + 4_000 }
  return {
    key: 'run', runId: 'run', turnIndex: 0,
    items: [
      { kind: 'thinking', key: 'before', runId: 'run', text: 'Work before compaction', isComplete: true,
        startedAtMs: START, completedAtMs: START + 3_000 },
      marker,
      { kind: 'thinking', key: 'after', runId: 'run', text: 'Work after compaction', isComplete: !isStreaming,
        startedAtMs: START + 4_000, ...(!isStreaming ? { completedAtMs: START + 7_000 } : {}) },
      ...(!isStreaming ? [{ kind: 'assistant' as const, key: 'answer', runId: 'run', segmentId: 'answer',
        text: 'COMPACTION_COMPLETE', phase: 'final_answer' as const, isFinal: true,
        startedAtMs: START + 7_000 }] : []),
    ],
  }
}

describe('one work disclosure across in-turn compaction', () => {
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot>

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(START + 8_000)
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.useRealTimers()
  })

  const renderRun = async (run: AgentRunEntry) => act(async () => root.render(
    <ChatScrollableTranscript
      userMessageEntries={[{ key: 'user', turnIndex: 0, messageIndex: 0, text: 'Do the work', sentAt: START }]}
      agentRunEntries={[run]}
      renderUserMessage={() => null}
      renderAgentItem={(item) => <div>{item.kind === 'thinking' || item.kind === 'assistant'
        ? item.text : item.kind === 'tool' ? item.label : ''}</div>}
      visualStyle="inline-start"
      suppressEmptyState
    />,
  ))

  it.each(forms)('keeps the %s divider visible under one continuous timer', async (form) => {
    const render = async (isStreaming: boolean) => act(async () => root.render(
      <ChatScrollableTranscript
        userMessageEntries={[{ key: 'user', turnIndex: 0, messageIndex: 0, text: 'Do the work', sentAt: START }]}
        agentRunEntries={[runWithCompaction(form, isStreaming)]}
        renderUserMessage={(entry) => <div>{entry.text}</div>}
        renderAgentItem={(item) => <div>{item.kind === 'thinking' || item.kind === 'assistant'
          ? item.text : item.kind === 'tool' ? item.label : ''}</div>}
        visualStyle="inline-start"
        isStreaming={isStreaming}
        suppressEmptyState
      />,
    ))

    await render(true)
    expect(container.querySelectorAll('[data-streaming-style-part="worked-disclosure"]')).toHaveLength(1)
    expect(container.textContent).toContain('Working for 8s')
    expect(container.textContent).not.toContain('Worked for')
    expect(container.textContent).toContain('Work before compaction')
    expect(container.textContent).toContain('Work after compaction')

    await render(false)
    expect(container.querySelectorAll('[data-streaming-style-part="worked-disclosure"]')).toHaveLength(1)
    expect(container.textContent).toContain('Worked for 7s')
    expect(container.textContent).toContain(form === 'system' ? 'Context automatically compacted.' : 'Compacted context')
    expect(container.textContent).toContain('COMPACTION_COMPLETE')
  })

  it.each(forms)('restores one work block around a %s marker', (form) => {
    const source = buildChatTurnRenderSource([runWithCompaction(form, false)])
    expect(source.workBlocks).toHaveLength(1)
    expect(source.workBlocks[0].durationMs).toBe(7_000)
    expect(source.finalAssistantBlocks).toEqual(['COMPACTION_COMPLETE'])
    const marker = form === 'system' ? 'context-compaction' : 'compaction-tool'
    expect(source.workBlocks[0].segments.map(segment => segment.kind)).toEqual(['work', marker, 'work'])
    expect(buildChatTurnRenderManifest([runWithCompaction(form, false)]).workBlocks[0].segments.map(segment => segment.kind))
      .toEqual(['work', marker, 'work'])
    expect(isChatTurnRestorationSource(buildChatTurnRestorationSource([runWithCompaction(form, false)]))).toBe(true)
    const layout = buildChatTurnLayoutPlan([runWithCompaction(form, false)], 640)
    expect(layout.blocks.filter(block => block.kind === 'work')).toHaveLength(1)
    expect(layout.blocks[0].height).toBe(40 + (form === 'system' ? 64 : 56))
  })

  it.each(forms)('separates expanded continuation after %s compaction without doubling the collapsed divider', async (form) => {
    await renderRun(runWithCompaction(form, false))
    const disclosure = container.querySelector('[data-streaming-style-part="worked-disclosure"]')!
    const toggle = container.querySelector<HTMLButtonElement>('[data-streaming-style-part="worked-disclosure-button"]')!
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(disclosure.classList.contains('border-b')).toBe(false)
    await act(async () => toggle.click())
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(disclosure.classList.contains('border-b')).toBe(true)
    await act(async () => toggle.click())
    expect(disclosure.classList.contains('border-b')).toBe(false)
  })

  it('separates ordinary completed work while retaining the trailing compaction exception', async () => {
    const run = runWithCompaction('CodexCompaction', false)
    const [before, compact, , answer] = run.items
    run.items = [before, answer]
    await renderRun(run)
    expect(container.querySelector('[data-streaming-style-part="worked-disclosure"]')?.classList.contains('border-b')).toBe(true)
    run.items = [before, compact, answer]
    await renderRun(run)
    await act(async () => container.querySelector<HTMLButtonElement>('[data-streaming-style-part="worked-disclosure-button"]')!.click())
    expect(container.querySelector('[data-streaming-style-part="worked-disclosure"]')?.classList.contains('border-b')).toBe(false)
    expect(container.textContent).toContain('Compacted context')
  })

  it.each(forms)('keeps standalone %s compaction outside work', async (form) => {
    const run = runWithCompaction(form, false)
    run.items = [run.items[1]]
    await renderRun(run)
    expect(container.querySelectorAll('[data-streaming-style-part="worked-disclosure"]')).toHaveLength(0)
    expect(container.textContent).toContain(form === 'system' ? 'Context automatically compacted.' : 'Compacted context')
    expect(buildChatTurnRenderSource([run]).workBlocks).toHaveLength(0)
  })

  it('preserves leading markers and multiple compactions without double-counting elapsed time', async () => {
    const run = runWithCompaction('CodexCompaction', false)
    const marker = run.items[1]
    run.items = [{ ...marker, key: 'leading' }, ...run.items.slice(0, 3),
      { ...marker, key: 'second' }, { ...run.items[2], key: 'after-second' }, run.items[3]]
    const source = buildChatTurnRenderSource([run])
    expect(source.orderedBlocks.map(block => block.kind)).toEqual(['compaction-tool', 'work', 'final-assistant'])
    expect(source.workBlocks).toHaveLength(1)
    expect(source.workBlocks[0].segments.map(segment => segment.kind)).toEqual([
      'work', 'compaction-tool', 'work', 'compaction-tool', 'work',
    ])
    expect(source.workBlocks[0].durationMs).toBe(7_000)
    expect(source.compactionToolCount).toBe(3)
    await renderRun(run)
    expect(container.querySelectorAll('[data-streaming-style-part="worked-disclosure"]')).toHaveLength(1)
    expect(container.textContent?.match(/Compacted context/g)).toHaveLength(3)
    expect(container.textContent).toContain('Worked for 7s')
  })

  it('keeps reconnects, compaction, and steers in one work block while assistant prose splits chronologically', async () => {
    const run = runWithCompaction('system', false)
    const before = run.items[0], compact = run.items[1], after = run.items[2], answer = run.items[3]
    const commentary: AgentEventItem = { kind: 'assistant', key: 'commentary', runId: 'run', segmentId: 'commentary',
      text: 'Continuing the same work.', isFinal: true, phase: 'commentary' }
    const reconnect: AgentEventItem = { kind: 'system', key: 'reconnect', runId: 'run', level: 'info',
      message: 'Reconnecting…', display: 'status', presentation: 'reconnecting' }
    const steer: AgentEventItem = { kind: 'system', key: 'steer', runId: 'run', level: 'info',
      message: 'Steered conversation', display: 'status', presentation: 'steering' }
    run.items = [before, reconnect, compact, steer, after, answer]
    expect(buildChatTurnRenderSource([run]).workBlocks).toHaveLength(1)
    await renderRun(run)
    expect(container.querySelectorAll('[data-streaming-style-part="worked-disclosure"]')).toHaveLength(1)

    for (const phase of ['commentary', 'partial_answer'] as const) {
      run.items = [before, compact, { ...commentary, phase }, after, answer]
      expect(buildChatTurnRenderSource([run]).orderedBlocks.map(block => block.kind)).toEqual([
        'work', 'final-assistant', 'work', 'final-assistant',
      ])
      await renderRun(run)
      expect(container.querySelectorAll('[data-streaming-style-part="worked-disclosure"]')).toHaveLength(2)
      expect(container.textContent).toContain('Continuing the same work.')
    }
  })

  it('includes a trailing compaction in elapsed work exactly once', async () => {
    const run = runWithCompaction('CodexCompaction', false)
    const marker = run.items[1]
    run.items = [run.items[0], marker, { ...marker, key: 'duplicate-marker' }]
    expect(buildChatTurnRenderSource([run]).workBlocks[0].durationMs).toBe(4_000)
    await renderRun(run)
    expect(container.querySelectorAll('[data-streaming-style-part="worked-disclosure"]')).toHaveLength(1)
    expect(container.textContent).toContain('Worked for 4s')
  })
})

describe('compaction divider token count', () => {
  function detailFor(tokensBefore: number): string {
    const item: ToolItem = { kind: 'tool', key: 'compact', runId: 'run', callId: 'compact', toolName: 'Compaction',
      tool: { kind: 'compaction' }, label: 'Compacted context', status: 'completed' }
    return renderToStaticMarkup(<CompactionTool item={item} payload={{ result: { success: { tokensBefore } } }} />)
  }

  it('rounds before choosing K or M, so it never shows 1000K', () => {
    expect(detailFor(999_499)).toContain('summarized ~999K tokens')
    expect(detailFor(999_600)).toContain('summarized ~1M tokens')
    expect(detailFor(1_250_000)).toContain('summarized ~1.3M tokens')
    expect(detailFor(850)).toContain('summarized ~850 tokens')
  })
})
