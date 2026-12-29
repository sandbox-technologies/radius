// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import type { AgentRunEntry } from '@inspector/chat-core'

import { buildChatHistoryString } from '../copyChatHistory'
import type { ChatTranscriptUserEntry } from '../../contexts/ChatTranscriptUserEntry'

function user(overrides: Partial<ChatTranscriptUserEntry> = {}): ChatTranscriptUserEntry {
  return {
    key: 'user-1',
    messageIndex: 0,
    turnIndex: 0,
    text: 'Find domain candidates',
    ...overrides,
  }
}

describe('copy chat history', () => {
  it('copies interleaved browser harness tool calls with code and result payloads', () => {
    const agentRun: AgentRunEntry = {
      key: 'run-1',
      runId: 'run-1',
      turnIndex: 0,
      items: [
        {
          kind: 'interleaved-explore',
          key: 'batch-1',
          runId: 'run-1',
          isActive: false,
          items: [
            {
              kind: 'thinking-segment',
              key: 'thinking-1',
              text: 'Checking RDAP from the active tab',
            },
            {
              kind: 'tool',
              key: 'tool-browser-run',
              runId: 'run-1',
              callId: 'browser-run-1',
              toolName: 'browser_run',
              label: 'Using the browser',
              status: 'completed',
              payload: {
                args: {
                  code: 'return await page.evaluate(() => fetch("https://rdap.org/domain/radiusbrowser.com").then(r => r.status));',
                  timeoutMs: 1000,
                },
                result: {
                  success: {
                    content: [{ type: 'text', text: '404' }],
                    details: { ok: true, status: 404 },
                  },
                },
              },
            },
          ],
        },
        {
          kind: 'assistant',
          key: 'assistant-1',
          runId: 'run-1',
          segmentId: 'assistant-1',
          text: 'radiusbrowser.com appears available by RDAP.',
          isFinal: true,
        },
      ],
    }

    const copied = buildChatHistoryString([user()], [agentRun])

    expect(copied).toContain('User: Find domain candidates')
    expect(copied).toContain('[Thinking]\nChecking RDAP from the active tab')
    expect(copied).toContain('[Tool: browser_run - Used the browser]')
    expect(copied).toContain('Status: completed')
    expect(copied).toContain('```js\nreturn await page.evaluate')
    expect(copied).toContain('"code": "[shown in Code block:')
    expect(copied).toContain('"status": 404')
    expect(copied).toContain('radiusbrowser.com appears available by RDAP.')
  })

  it('copies failed tool calls instead of dropping their debugging payload', () => {
    const agentRun: AgentRunEntry = {
      key: 'run-1',
      runId: 'run-1',
      turnIndex: 0,
      items: [
        {
          kind: 'tool',
          key: 'tool-browser-run',
          runId: 'run-1',
          callId: 'browser-run-1',
          toolName: 'browser_run',
          label: 'Using the browser',
          status: 'cancelled',
          payload: {
            args: { code: 'return document.title' },
            result: { error: { message: 'No active Radius browser tab' } },
          },
        },
      ],
    }

    const copied = buildChatHistoryString([user()], [agentRun])

    expect(copied).toContain('[Tool: browser_run - Browser action failed]')
    expect(copied).toContain('Status: cancelled')
    expect(copied).toContain('return document.title')
    expect(copied).toContain('No active Radius browser tab')
  })

  it('keeps steering entries in their parent turn and appends same-turn agent runs', () => {
    const firstRun: AgentRunEntry = {
      key: 'run-1',
      runId: 'run-1',
      turnIndex: 0,
      items: [
        {
          kind: 'assistant',
          key: 'assistant-1',
          runId: 'run-1',
          segmentId: 'assistant-1',
          text: 'First reply.',
          isFinal: true,
        },
      ],
    }
    const secondRun: AgentRunEntry = {
      key: 'run-2',
      runId: 'run-2',
      turnIndex: 0,
      items: [
        {
          kind: 'assistant',
          key: 'assistant-2',
          runId: 'run-2',
          segmentId: 'assistant-2',
          text: 'Steered reply.',
          isFinal: true,
        },
      ],
    }

    const copied = buildChatHistoryString(
      [
        user({ key: 'user-1', text: 'hello' }),
        user({ key: 'steer-1', messageIndex: 1, text: 'actually steer', delivery: 'steer' }),
        user({ key: 'user-2', messageIndex: 2, turnIndex: 1, text: 'next turn' }),
      ],
      [firstRun, secondRun],
    )

    expect(copied).toContain('User: hello\n\nUser: actually steer')
    expect(copied).toContain('First reply.\n\nSteered reply.')
    expect(copied).toContain('---\n\nUser: next turn')
  })

  it('keeps the line breaks of a composer HTML message', () => {
    const copied = buildChatHistoryString(
      [
        user({ text: '<p>first line</p><p>second line</p>', contentAsHTML: true }),
        user({ key: 'steer-1', messageIndex: 1, text: '<p>steer one<br>steer two</p>', contentAsHTML: true, delivery: 'steer' }),
      ],
      [],
    )

    expect(copied).toBe('User: first line\nsecond line\n\nUser: steer one\nsteer two')
  })

  it('decodes entities and keeps list items and empty paragraphs apart', () => {
    const copied = buildChatHistoryString(
      [user({ text: '<p>Tom &amp; Jerry</p><p></p><ul><li><p>one</p></li><li><p>two</p></li></ul>', contentAsHTML: true })],
      [],
    )

    expect(copied).toBe('User: Tom & Jerry\n\none\ntwo')
  })

  it('redacts sensitive browser harness payloads when copying chat history', () => {
    const agentRun: AgentRunEntry = {
      key: 'run-1',
      runId: 'run-1',
      turnIndex: 0,
      items: [
        {
          kind: 'tool',
          key: 'tool-browser-type',
          runId: 'run-1',
          callId: 'browser-type-1',
          toolName: 'browser_clipboard_write',
          label: 'Writing browser clipboard',
          status: 'completed',
          payload: {
            args: {
              items: [{ entries: [{ mimeType: 'text/plain', text: 'clipboard secret' }, { mimeType: 'image/png', base64: 'YWJjZGVm' }] }],
            },
            result: {
              success: {
                ok: true,
                items: [{ entries: [{ mimeType: 'text/plain', text: 'clipboard secret' }, { mimeType: 'image/png', base64: 'YWJjZGVm' }] }],
              },
            },
          },
        },
      ],
    }

    const copied = buildChatHistoryString([user()], [agentRun])

    expect(copied).toContain('[clipboard text omitted 16 chars]')
    expect(copied).toContain('[base64 data omitted]')
    expect(copied).not.toContain('clipboard secret')
    expect(copied).not.toContain('YWJjZGVm')
  })
})
