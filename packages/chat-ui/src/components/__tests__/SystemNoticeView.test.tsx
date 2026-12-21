// @vitest-environment jsdom

import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { SystemNoticeView } from '../SystemNoticeView'
import { ChatMessageEditingContext } from '../../contexts/ChatMessageEditingContext'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true

describe('SystemNoticeView', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it('offers edit and retry only for an identifiable human prompt and targets that exact message', async () => {
    const requested: string[] = []
    const render = (details?: Record<string, unknown>) => (
      <ChatMessageEditingContext.Provider value={{
        editingKey: null, editingIndex: null, setEditingState() {},
        canEditMessage: (key) => key === 'original-prompt',
        requestEditMessage: (key) => requested.push(key),
      }}>
        <SystemNoticeView item={{ kind: 'system', key: 'refusal', level: 'warning', display: 'status', message: 'Claude could not answer.', details }} />
      </ChatMessageEditingContext.Provider>
    )
    await act(async () => root.render(render({ refusedMessageId: 'original-prompt' })))
    const button = container.querySelector('button')!
    expect(button.textContent).toBe('Edit and retry')
    await act(async () => button.click())
    expect(requested).toEqual(['original-prompt'])
    await act(async () => root.render(render({ refusedMessageId: 'missing-prompt' })))
    expect(container.querySelector('button')).toBeNull()
    await act(async () => root.render(render()))
    expect(container.querySelector('button')).toBeNull()
  })

  it('renders reconnect progress with the streaming tool-row treatment', async () => {
    await act(async () => {
      root.render(
        <SystemNoticeView
          isStreaming
          item={{
            kind: 'system',
            key: 'reconnect-1',
            level: 'info',
            message: 'Reconnecting... 1/5',
            display: 'status',
            presentation: 'reconnecting',
          }}
        />,
      )
    })

    const status = container.querySelector<HTMLElement>(
      '[data-streaming-style-part="reconnecting-status"]',
    )
    const icon = container.querySelector<SVGElement>(
      '[data-streaming-style-part="reconnecting-status-icon"]',
    )
    const text = container.querySelector<HTMLElement>(
      '[data-streaming-style-part="reconnecting-status-text"]',
    )

    expect(status?.getAttribute('role')).toBe('status')
    expect(status?.className).toContain('text-sm')
    expect(status?.className).toContain('text-neutral-400')
    expect(icon?.classList.contains('lucide-wifi-off')).toBe(true)
    expect(text?.textContent).toBe('Reconnecting... 1/5')
    expect(text?.style.animation).toContain('shimmer-sweep')

    await act(async () => {
      root.render(
        <SystemNoticeView
          item={{
            kind: 'system',
            key: 'reconnect-1',
            level: 'info',
            message: 'Reconnecting... 1/5',
            display: 'status',
            presentation: 'reconnecting',
          }}
        />,
      )
    })

    expect(
      container.querySelector<HTMLElement>(
        '[data-streaming-style-part="reconnecting-status-text"]',
      )?.style.animation,
    ).toBe('')
  })
})
