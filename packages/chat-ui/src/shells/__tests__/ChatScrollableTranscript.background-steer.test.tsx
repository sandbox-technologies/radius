// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { AgentRunEntry } from '@inspector/chat-core'
import type { ChatTranscriptUserEntry } from '../../contexts/ChatTranscriptUserEntry'
import { ChatScrollableTranscript } from '../ChatScrollableTranscript'
import { SharedAgentItemRenderer } from '../../agent-items/SharedAgentItemRenderer'

vi.mock('@lobehub/icons', () => ({ Claude: () => null }))
;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const user: ChatTranscriptUserEntry = { key: 'root-user', turnIndex: 0, messageIndex: 0, text: 'ROOT' }
const rootRun: AgentRunEntry = {
  key: 'root-run', runId: 'root-run', turnId: 'root-turn', turnIndex: 0,
  items: [{ kind: 'assistant', key: 'answer', runId: 'root-run', segmentId: 'answer', text: 'ANSWER', isFinal: true }],
}
const continuation: AgentRunEntry = {
  key: 'background', runId: 'background', turnId: 'background-turn', turnIndex: 1,
  origin: 'agent', parentTurnIndex: 0,
  items: [{ kind: 'thinking', key: 'thinking', runId: 'background', text: 'CONTINUING', isComplete: false }],
}
const steer = (key = 'pending'): ChatTranscriptUserEntry => ({
  key, turnIndex: 1, turnId: 'background-turn', messageIndex: 1, text: 'STEER', delivery: 'steer',
})
let container: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', () => 0)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})
async function render(users: ChatTranscriptUserEntry[], runs: AgentRunEntry[], maxTurnGroups?: number) {
  await act(async () => root.render(<ChatScrollableTranscript
    userMessageEntries={users}
    agentRunEntries={runs}
    renderUserMessage={entry => <p data-user={entry.key}>{entry.text}</p>}
    renderAgentItem={item => item.kind === 'system' ? <SharedAgentItemRenderer item={item} /> : <p>{'text' in item ? item.text : ''}</p>}
    visualStyle="inline-start"
    isStreaming
    suppressEmptyState
    containOffscreenTurnGroups={false}
    renderWindow={maxTurnGroups ? { maxTurnGroups } : undefined}
  />))
}
const group = (key: string) => container.querySelector(`[data-user="${key}"]`)?.closest('[data-chat-turn-group]')

test('pending and confirmed steering messages share the background continuation display group', async () => {
  const pending = steer()
  await render([user, pending], [rootRun, continuation])
  expect(group('root-user')?.textContent).toContain('STEER')
  expect(pending.turnIndex).toBe(1)
  expect(pending.turnId).toBe('background-turn')
  await render([user, steer('confirmed')], [rootRun, continuation])
  expect(group('root-user')?.textContent).toContain('STEER')
  expect(container.querySelectorAll('[data-user="confirmed"]')).toHaveLength(1)
})

test('completion and a later user turn cannot reassign a steer through numeric index reuse', async () => {
  const completed = { ...continuation, items: continuation.items.map(item => ({ ...item, isComplete: true })) }
  const nextUser = { ...user, key: 'next-user', turnIndex: 1, messageIndex: 2, text: 'NEXT' }
  const nextRun = { ...rootRun, key: 'next-run', runId: 'next-run', turnId: 'next-turn', turnIndex: 1 }
  await render([user, steer('confirmed'), nextUser], [rootRun, completed, nextRun])
  expect(group('root-user')?.textContent).toContain('STEER')
  expect(group('next-user')?.textContent).not.toContain('STEER')
})

test('a foreground steer retains ordinary turn membership', async () => {
  await render([user, { ...steer(), turnIndex: 0, turnId: 'root-turn' }], [rootRun])
  expect(group('root-user')?.textContent).toContain('STEER')
})

test('legacy continuations without a parent stamp use the same preceding user group', async () => {
  await render([user, steer()], [rootRun, { ...continuation, parentTurnIndex: undefined }])
  expect(group('root-user')?.textContent).toContain('STEER')
})

test('a history window hides and restores a continuation and its steering messages together', async () => {
  const nextUser = { ...user, key: 'next-user', turnIndex: 1, messageIndex: 2, text: 'NEXT' }
  const nextRun = { ...rootRun, key: 'next-run', runId: 'next-run', turnId: 'next-turn', turnIndex: 1 }
  const users = [user, steer('confirmed'), nextUser]
  const runs = [rootRun, continuation, nextRun]
  await render(users, runs, 1)
  expect(container.textContent).not.toContain('STEER')
  expect(group('next-user')).toBeTruthy()
  await render(users, runs, 2)
  expect(group('root-user')?.textContent).toContain('STEER')
  expect(group('next-user')?.textContent).not.toContain('STEER')
})

test('a legacy background answer keeps bubble order', async () => {
  const users: ChatTranscriptUserEntry[] = [user,
    { key: 'ordinary', turnIndex: 0, turnId: 'root-turn', messageIndex: 1, text: 'Ordinary steer', delivery: 'steer' },
    { ...steer('answer'), messageIndex: 2, text: 'Format? Markdown', questionReplies: [{}] },
  ]
  const parent: AgentRunEntry = { ...rootRun, items: [{
    kind: 'system', key: 'parent-steer', runId: rootRun.runId, level: 'info',
    message: 'Steered conversation', display: 'status', presentation: 'steering', details: { steeringSource: 'user' },
  }] }
  const child: AgentRunEntry = { ...continuation, items: [
    { kind: 'thinking', key: 'child-work', runId: continuation.runId, text: 'Working', isComplete: true },
    { kind: 'system', key: 'child-steer', runId: continuation.runId, level: 'info',
      message: 'Steered conversation', display: 'status', presentation: 'steering' },
    { kind: 'assistant', key: 'child-final', runId: continuation.runId, segmentId: 'child-final', text: 'Done', isFinal: true },
  ] }
  const renderPhase = async (run: AgentRunEntry) => {
    await act(async () => root.render(<ChatScrollableTranscript userMessageEntries={users} agentRunEntries={[parent, run]}
      renderUserMessage={entry => <p data-user={entry.key}>{entry.text}</p>}
      renderAgentItem={item => <SharedAgentItemRenderer item={item} />}
      visualStyle="inline-start" containOffscreenTurnGroups={false} />))
  }
  const bubbleKeys = () => Array.from(container.querySelectorAll<HTMLElement>('[data-user]')).map(element => element.dataset.user)
  await renderPhase(child)
  expect(bubbleKeys()).toEqual(['root-user', 'ordinary', 'answer'])
  expect(container.textContent?.match(/Steered conversation/g)).toHaveLength(1)
})


test('an immediate steer is visibly a steer before the first run starts, then reconciles once', async () => {
  const pending = { ...steer('stable-client-id'), turnIndex: 0, turnId: undefined }
  await render([user, pending], [])
  expect(container.querySelectorAll('[data-user="stable-client-id"]')).toHaveLength(1)
  expect(container.querySelector('[data-chat-steer-intent]')?.textContent).toBe('Steer')
  const started: AgentRunEntry = { ...rootRun, items: [] }
  await render([user, { ...pending, turnId: rootRun.turnId }], [started])
  expect(container.querySelectorAll('[data-user="stable-client-id"]')).toHaveLength(1)
  expect(container.querySelectorAll('[data-chat-steer-intent]')).toHaveLength(1)
  const accepted: AgentRunEntry = { ...started, items: [{
    kind: 'system', key: 'accepted', runId: started.runId, level: 'info',
    message: 'Steered conversation', display: 'status', presentation: 'steering',
  }] }
  await render([user, { ...pending, turnId: rootRun.turnId }], [accepted])
  expect(container.querySelectorAll('[data-user="stable-client-id"]')).toHaveLength(1)
  expect(container.querySelectorAll('[data-chat-steer-intent]')).toHaveLength(0)
  expect(container.textContent?.match(/Steered conversation/g)).toHaveLength(1)
})
