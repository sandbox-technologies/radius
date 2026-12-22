import { describe, expect, it } from 'vitest'

import {
  buildChatTextRenderManifest,
  buildChatTurnRenderSource,
  buildChatTurnRenderManifest,
  buildChatTurnRestorationSource,
  isChatTurnRestorationSource,
  type AgentRunEntry,
} from '../index'

describe('chat turn render manifest', () => {
  it('preserves assistant prose chronologically across work boundaries', () => {
    const text = (key: string) => ({
      kind: 'assistant' as const, key, runId: 'r', segmentId: key, text: key, isFinal: true,
    })
    const tool = (key: string) => ({
      kind: 'tool' as const, key, runId: 'r', callId: key, label: 'Read', toolName: 'Read', status: 'completed' as const,
    })
    const source = buildChatTurnRenderSource([{
      key: 'r', runId: 'r', turnIndex: 0,
      items: [text('a'), text('b'), tool('one'), text('c'), tool('two'), text('d'), text('e')],
    }])
    expect(source.finalAssistantBlocks).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(source.orderedBlocks.map(block => block.kind)).toEqual([
      'final-assistant',
      'final-assistant',
      'work',
      'final-assistant',
      'work',
      'final-assistant',
      'final-assistant',
    ])
  })

  it('keeps every prose and work block beyond 64 prose and 32 work blocks', () => {
    const pairs = 70
    const items: AgentRunEntry['items'] = []
    for (let index = 0; index < pairs; index += 1) {
      items.push({ kind: 'assistant', key: `c${index}`, runId: 'r', segmentId: `c${index}`, text: `Step ${index}`, isFinal: true })
      items.push({ kind: 'tool', key: `t${index}`, runId: 'r', callId: `t${index}`, label: 'Read', toolName: 'Read', status: 'completed' })
    }
    items.push({ kind: 'assistant', key: 'answer', runId: 'r', segmentId: 'answer', text: 'Final answer', phase: 'final_answer', isFinal: true })
    const runs: AgentRunEntry[] = [{ key: 'r', runId: 'r', turnIndex: 0, items }]

    const source = buildChatTurnRenderSource(runs)
    expect(source.finalAssistantBlocks).toHaveLength(pairs + 1)
    expect(source.finalAssistantBlocks.at(-1)).toBe('Final answer')
    expect(source.workBlocks).toHaveLength(pairs)
    expect(source.orderedBlocks).toHaveLength(pairs * 2 + 1)
    expect(source.orderedBlocks.at(-1)).toEqual({ kind: 'final-assistant', blockIndex: pairs })

    const manifest = buildChatTurnRenderManifest(runs)
    expect(manifest.finalAssistantBlocks).toHaveLength(pairs + 1)
    expect(manifest.workBlocks).toHaveLength(pairs)

    // A restoration source is either the complete chronological turn or none.
    const restored = buildChatTurnRestorationSource(runs)
    expect(restored).not.toBeNull()
    expect(restored!.orderedBlocks).toEqual(source.orderedBlocks)
    expect(isChatTurnRestorationSource(restored)).toBe(true)
  })

  it('restores partial answers outside work in their original order', () => {
    const source = buildChatTurnRenderSource([{
      key: 'r', runId: 'r', turnIndex: 0, items: [
        { kind: 'tool', key: 't1', runId: 'r', callId: 't1', label: 'Read', toolName: 'Read', status: 'completed' },
        { kind: 'assistant', key: 'p', runId: 'r', segmentId: 'p', text: 'First result.', phase: 'partial_answer', isFinal: true },
        { kind: 'tool', key: 't2', runId: 'r', callId: 't2', label: 'Read', toolName: 'Read', status: 'completed' },
        { kind: 'assistant', key: 'a', runId: 'r', segmentId: 'a', text: 'Remaining result.', phase: 'final_answer', isFinal: true },
      ],
    }])
    expect(source.orderedBlocks.map((block) => block.kind)).toEqual(['work', 'final-assistant', 'work', 'final-assistant'])
    expect(source.finalAssistantBlocks).toEqual(['First result.', 'Remaining result.'])
  })

  it('retains expanded error text and rejects oversized visible Markdown without truncation', () => {
    const run: AgentRunEntry = {
      key: 'run', runId: 'run', turnIndex: 0,
      items: [
        { kind: 'thinking', key: 'work', runId: 'run', text: 'Details needed to understand the failure', isComplete: true },
        { kind: 'error', key: 'error', runId: 'run', message: 'Failed',
          details: { title: 'Response reached its output limit', guidance: 'Send Continue to continue.' } },
        { kind: 'assistant', key: 'answer', runId: 'run', segmentId: 'answer', text: 'Try again.', isFinal: true },
      ],
    }
    const source = buildChatTurnRestorationSource([run])!
    expect(source.workBlocks[0].hasError).toBe(true)
    expect(source.workBlocks[0].expandedTextBlocks).toContain('Details needed to understand the failure')
    expect(source.workBlocks[0].expandedTextBlocks).toContain('Response reached its output limit\nSend Continue to continue.')
    expect(isChatTurnRestorationSource(source)).toBe(true)
    expect(isChatTurnRestorationSource({ ...source, orderedBlocks: [{ kind: 'final-assistant', blockIndex: 100 }] })).toBe(false)
    const answer = run.items.at(-1)!
    if (answer.kind === 'assistant') answer.text = 'Large answer '.repeat(10_000)
    expect(buildChatTurnRestorationSource([run])).toBeNull()
  })

  it('keeps expired historical questions in work and out of the final answer', () => {
    const runs: AgentRunEntry[] = [{
      key: 'r', runId: 'r', turnIndex: 0, items: [
        { kind: 'tool', key: 't', runId: 'r', callId: 't', label: 'Read', toolName: 'Read', status: 'completed' },
        { kind: 'assistant', key: 'q', runId: 'r', segmentId: 'q', text: '', isFinal: true,
          asyncQuestions: [{ question: 'Which format?', header: 'Format', options: [] }] },
        { kind: 'assistant', key: 'a', runId: 'r', segmentId: 'a', text: 'Finished', isFinal: true },
      ],
    }]
    const source = buildChatTurnRenderSource(runs)
    expect(source.orderedBlocks.map((block) => block.kind)).toEqual(['work', 'final-assistant'])
    expect(source.topLevelStatusBlocks).toEqual([])
    expect(source.workBlocks[0].expandedTextBlocks).toContain('Which format?')
    expect(source.finalAssistantBlocks).toEqual(['Finished'])
  })

  it('collapses an answered question into work without treating it as a final answer', () => {
    const source = buildChatTurnRenderSource([{
      key: 'r', runId: 'r', turnIndex: 0, items: [{
        kind: 'assistant', key: 'q', runId: 'r', segmentId: 'q', text: '', isFinal: true,
        questionResolution: 'answered', asyncQuestions: [{ question: 'Which format?', header: 'Format', options: [] }],
      }],
    }])
    expect(source.orderedBlocks.map((block) => block.kind)).toEqual(['work'])
    expect(source.finalAssistantBlocks).toEqual([])
    expect(source.topLevelStatusBlocks).toEqual([])
    expect(source.workBlocks[0].expandedTextBlocks).toEqual(['Which format?'])
  })

  it('separates wrapping prose from capped code-block geometry', () => {
    expect(buildChatTextRenderManifest('Before\n```ts\nconst a = 1\nconst b = 2\n```\nAfter')).toEqual({
      proseCharacterCount: 12,
      proseExplicitLineCount: 2,
      codeBlockLineCounts: [2],
      imageCount: 0,
      blockBreakCount: 0,
      headingCount: 0,
      listItemCount: 0,
      tableRowCount: 0,
    })
  })

  it.each([undefined, 'user', 'question-answer'] as const)('describes collapsed work, %s steering, plan, compaction, final code, and files', (steeringSource) => {
    const run: AgentRunEntry = {
      key: 'run-1',
      runId: 'run-1',
      turnIndex: 4,
      items: [
        {
          kind: 'thinking',
          key: 'thinking',
          runId: 'run-1',
          text: 'Considering the implementation',
          isComplete: true,
          startedAtMs: 1_000,
          completedAtMs: 5_000,
        },
        {
          kind: 'tool',
          key: 'read',
          runId: 'run-1',
          callId: 'read',
          label: 'Read',
          toolName: 'Read',
          status: 'completed',
        },
        {
          kind: 'system',
          key: 'steer',
          runId: 'run-1',
          level: 'info',
          display: 'status',
          presentation: 'steering',
          message: 'Steered conversation',
          ...(steeringSource ? { details: { steeringSource } } : {}),
        },
        {
          kind: 'assistant',
          key: 'answer',
          runId: 'run-1',
          segmentId: 'answer',
          isFinal: true,
          text: 'Done.\n```ts\nconst answer = 42\n```',
        },
        {
          kind: 'tool',
          key: 'plan',
          runId: 'run-1',
          callId: 'plan',
          label: 'Plan',
          toolName: 'CodexPlan',
          tool: { kind: 'plan', protocol: 'native', isExploreLike: false },
          status: 'completed',
          payload: { args: { markdown: '## Plan\n\n1. Ship it' } },
        },
        {
          kind: 'system',
          key: 'compaction',
          runId: 'run-1',
          level: 'info',
          message: 'Context automatically compacted',
        },
      ],
      fileDeltas: ['a.ts', 'b.ts', 'c.ts'].map(path => ({ path, kind: 'modify', linesAdded: 1, linesRemoved: 0 })),
    }

    const manifest = buildChatTurnRenderManifest([run])
    const source = buildChatTurnRenderSource([run])
    const status = steeringSource === 'question-answer' ? '' : 'Steered conversation'
    expect(source.finalAssistantBlocks).toEqual(['Done.\n```ts\nconst answer = 42\n```'])
    expect(source.workBlocks[0]?.segments).toEqual([
      { kind: 'work' },
      { kind: 'steering', steerOrdinal: 0, status, ...(steeringSource ? { steeringSource } : {}) },
    ])
    expect(manifest.version).toBe(2)
    expect(manifest.workBlocks).toHaveLength(1)
    expect(manifest.workBlocks[0]).toMatchObject({
      itemCount: status ? 3 : 2,
      toolRowCount: 1,
      hasError: false,
      durationMs: 4_000,
    })
    expect(manifest.workBlocks[0].pinnedStatusBlocks).toHaveLength(status ? 1 : 0)
    expect(manifest.workBlocks[0].segments).toEqual([
      { kind: 'work' },
      {
        kind: 'steering',
        steerOrdinal: 0,
        ...(steeringSource ? { steeringSource } : {}),
        status: buildChatTextRenderManifest(status),
      },
    ])
    expect(manifest.finalAssistantBlocks[0].codeBlockLineCounts).toEqual([1])
    expect(manifest.planDocumentBlocks).toHaveLength(1)
    expect(manifest.contextCompactionCount).toBe(1)
    expect(manifest.fileSummaryCounts).toEqual([3])
    expect(manifest.orderedBlocks.map((block) => block.kind)).toEqual([
      'work',
      'final-assistant',
      'plan-document',
      'context-compaction',
      'file-summary',
    ])
  })

  it('records separate Worked disclosures split by a top-level status', () => {
    const run: AgentRunEntry = {
      key: 'run-2',
      runId: 'run-2',
      turnIndex: 5,
      items: [
        { kind: 'log', key: 'a', runId: 'run-2', source: 'test', text: 'first' },
        {
          kind: 'system',
          key: 'status',
          runId: 'run-2',
          level: 'info',
          display: 'status',
          presentation: 'stopped',
          message: 'Stopped',
        },
        { kind: 'error', key: 'b', runId: 'run-2', message: 'failed loudly' },
      ],
    }

    const manifest = buildChatTurnRenderManifest([run])
    expect(manifest.workBlocks).toHaveLength(2)
    expect(manifest.workBlocks[0].hasError).toBe(true)
    expect(manifest.workBlocks[1].hasError).toBe(true)
    expect(manifest.topLevelStatusBlocks).toHaveLength(1)
  })

  it('keeps pinned transition rows out of expanded error-body geometry', () => {
    const run: AgentRunEntry = {
      key: 'run-3',
      runId: 'run-3',
      turnIndex: 6,
      items: [
        { kind: 'log', key: 'work', runId: 'run-3', source: 'test', text: 'working' },
        {
          kind: 'system',
          key: 'reconnect',
          runId: 'run-3',
          level: 'info',
          display: 'status',
          presentation: 'reconnecting',
          message: 'Reconnecting',
        },
        { kind: 'error', key: 'error', runId: 'run-3', message: 'failed' },
      ],
    }

    const manifest = buildChatTurnRenderManifest([run])
    expect(manifest.workBlocks).toHaveLength(1)
    expect(manifest.workBlocks[0]).toMatchObject({
      hasError: true,
      itemCount: 3,
    })
    expect(manifest.workBlocks[0].pinnedStatusBlocks).toHaveLength(1)
    expect(manifest.workBlocks[0].expandedTextBlocks).toHaveLength(2)
  })
})
