import assert from 'node:assert/strict'
import { describe, it } from 'vitest'

import type { InterleavedExploreItem, ToolItem } from '@inspector/chat-core'

import { normalizeInterleavedWork } from '../interleavedWorkOrder'

function tool(key: string): ToolItem {
  return {
    kind: 'tool',
    key,
    runId: 'run-1',
    callId: `${key}-call`,
    label: `Ran ${key}`,
    status: 'completed',
    toolName: 'Bash',
  }
}

function interleaved(
  items: InterleavedExploreItem['items'],
  isActive: boolean,
): InterleavedExploreItem {
  return {
    kind: 'interleaved-explore',
    key: 'work-1',
    runId: 'run-1',
    items,
    isActive,
    startedAtMs: 1,
    completedAtMs: isActive ? undefined : 2,
  }
}

describe('normalizeInterleavedWork', () => {
  it('ignores malformed cached children while preserving valid tools and live reasoning', () => {
    const before = tool('before')
    const reasoning = { kind: 'thinking-segment' as const, key: 'active-reasoning', text: 'working' }
    const valid = interleaved([before, reasoning], true)
    const corrupted = interleaved([
      before,
      { kind: '', key: '', status: '' },
      { kind: 'thinking-segment', key: 'missing-text' },
      reasoning,
      { kind: '', key: '' },
    ] as InterleavedExploreItem['items'], true)

    assert.deepEqual(normalizeInterleavedWork(corrupted), normalizeInterleavedWork(valid))
  })

  it('keeps tools in one group across completed reasoning that will not render', () => {
    const item = interleaved([
      tool('before'),
      { kind: 'thinking-segment', key: 'hidden-reasoning', text: 'private reasoning' },
      tool('after'),
    ], false)

    assert.deepEqual(normalizeInterleavedWork(item), item)
  })

  it('keeps tools in one group when later work makes earlier reasoning non-visible', () => {
    const item = interleaved([
      tool('before'),
      { kind: 'thinking-segment', key: 'hidden-reasoning', text: 'private reasoning' },
      tool('after'),
    ], true)

    assert.deepEqual(normalizeInterleavedWork(item), item)
  })

  it('retains the group identity with live trailing reasoning', () => {
    const item = interleaved([
      tool('before'),
      { kind: 'thinking-segment', key: 'active-reasoning', text: 'private reasoning' },
    ], true)

    assert.equal(normalizeInterleavedWork(item), item)
  })
})
