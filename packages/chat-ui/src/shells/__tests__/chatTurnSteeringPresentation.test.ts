import { describe, expect, it } from 'vitest'
import {
  buildChatTurnRenderManifest,
  buildChatTurnRestorationSource,
  type AgentRunEntry,
} from '@inspector/chat-core'
import { buildChatTurnLayoutPlan } from '../chatTurnDeterministicLayout'
import { resolveChatTurnSteeringPresentation } from '../chatTurnSteeringPresentation'

const answer = { questionReplies: [{}] }
const ordinary = {}

function fixture(sources: Array<string | undefined>, withWork: boolean): AgentRunEntry {
  return {
    key: 'run', runId: 'run', turnIndex: 0,
    items: [
      ...(withWork ? [{ kind: 'thinking' as const, key: 'work', text: 'Working', isComplete: true }] : []),
      ...sources.map((source, index) => ({
        kind: 'system' as const, key: `steer-${index}`, level: 'info' as const,
        message: 'Steered conversation', display: 'status' as const, presentation: 'steering' as const,
        ...(source === undefined ? {} : { details: { steeringSource: source } }),
      })),
      { kind: 'assistant', key: 'final', runId: 'run', segmentId: 'final', text: 'Finished.', isFinal: true },
    ],
  }
}

describe('legacy question-answer steering presentation', () => {
  it.each([false, true])('matches explicit steering geometry with work=%s', (withWork) => {
    for (const width of [320, 760]) {
      for (const entries of [[answer], [answer, ordinary, answer]]) {
        const legacy = fixture(entries.map(() => undefined), withWork)
        const tagged = fixture(entries.map((entry) => entry === answer ? 'question-answer' : 'user'), withWork)
        const expected = buildChatTurnLayoutPlan([tagged], width)
        const rich = resolveChatTurnSteeringPresentation(legacy, entries)
        expect(buildChatTurnLayoutPlan([rich], width)).toEqual(expected)
      }
    }
  })

  it('preserves explicit user tags even when a corresponding bubble looks like an answer', () => {
    const run = fixture(['user', 'question-answer', undefined], false)
    const entries = [answer, ordinary, ordinary]
    expect(resolveChatTurnSteeringPresentation(run, entries)).toBe(run)
    const source = buildChatTurnRestorationSource([run])!
    const manifest = buildChatTurnRenderManifest([run])
    expect(source.workBlocks[0].segments[0]).toMatchObject({ steeringSource: 'user' })
    expect(manifest.workBlocks[0].segments[0]).toMatchObject({ steeringSource: 'user' })
  })

  it('reclassifies fresh input when question metadata arrives without mutating cached geometry', () => {
    const run = fixture([undefined], false)
    const original = JSON.stringify(run)
    expect(resolveChatTurnSteeringPresentation(run, [ordinary])).toBe(run)
    const resolved = resolveChatTurnSteeringPresentation(run, [answer])
    expect(buildChatTurnLayoutPlan([run], 760).height - buildChatTurnLayoutPlan([resolved], 760).height).toBe(68)
    expect(JSON.stringify(run)).toBe(original)
  })
})
