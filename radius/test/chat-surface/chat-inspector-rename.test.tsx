// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { ChatInspectorApi } from '../../src/shared/chat/inspector'
import { ChatInspector } from '../../src/renderer/features/chat/inspector/chat-inspector'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const originalResizeObserver = globalThis.ResizeObserver
beforeEach(() => {
  if (!globalThis.ResizeObserver) {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  }
})

const cleanups: Array<() => void> = []
afterEach(() => {
  while (cleanups.length) cleanups.pop()?.()
  globalThis.ResizeObserver = originalResizeObserver
})

const noopApi: ChatInspectorApi = async () => ({
  workspace: null,
  attachments: [],
  pullRequests: [],
  discoveredPullRequests: [],
})

function setInputValue(input: HTMLInputElement, value: string): void {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')
  descriptor?.set?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

async function mountInspector(props: {
  conversationId?: string
  chatTitle?: string
  onRenameChat?: (title: string) => void
  inSplitPane?: boolean
}) {
  const container = document.createElement('div')
  container.className = 'codex-subagent-parent'
  document.body.appendChild(container)
  const root = createRoot(container)
  const render = async (nextProps = props) => {
    await act(async () => {
      root.render(
        <ChatInspector
          conversationId={nextProps.conversationId ?? 'chat-1'}
          chatTitle={nextProps.chatTitle ?? 'Fix Chinese Character Encoding'}
          onRenameChat={nextProps.onRenameChat}
          inSplitPane={nextProps.inSplitPane ?? false}
          api={noopApi}
          agents={[]}
          onOpenSubagent={() => {}}
          onOpenTarget={() => {}}
        />,
      )
      await Promise.resolve()
    })
  }
  await render(props)
  cleanups.push(() => {
    act(() => { root.unmount() })
    container.remove()
  })
  return { container, rerender: render }
}

it('renames the chat inline on click + Enter without double-committing on blur', async () => {
  const onRenameChat = vi.fn()
  const { container } = await mountInspector({ chatTitle: 'Old Title', onRenameChat })

  const button = container.querySelector<HTMLButtonElement>('button.chat-inspector-title-button')
  expect(button).not.toBeNull()
  expect(button?.textContent).toBe('Old Title')

  act(() => { button!.click() })
  const input = container.querySelector<HTMLInputElement>('input.chat-inspector-title-input')
  expect(input).not.toBeNull()
  expect(input?.value).toBe('Old Title')
  expect(document.activeElement).toBe(input)

  act(() => {
    setInputValue(input!, '  Renamed   Chat  ')
  })
  act(() => {
    input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })

  expect(onRenameChat).toHaveBeenCalledTimes(1)
  expect(onRenameChat).toHaveBeenCalledWith('Renamed Chat')
  expect(container.querySelector('input.chat-inspector-title-input')).toBeNull()
  const updatedButton = container.querySelector<HTMLButtonElement>('button.chat-inspector-title-button')
  expect(updatedButton?.textContent).toBe('Renamed Chat')
  expect(document.activeElement).toBe(updatedButton)
})

it('does not commit on Enter while an IME composition is active', async () => {
  const onRenameChat = vi.fn()
  const { container } = await mountInspector({ chatTitle: 'Old Title', onRenameChat })

  act(() => {
    container.querySelector<HTMLButtonElement>('button.chat-inspector-title-button')!.click()
  })
  const input = container.querySelector<HTMLInputElement>('input.chat-inspector-title-input')!
  act(() => { setInputValue(input, '你好') })

  act(() => {
    const composingEnter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    Object.defineProperty(composingEnter, 'isComposing', { value: true })
    input.dispatchEvent(composingEnter)
  })
  expect(onRenameChat).not.toHaveBeenCalled()
  expect(container.querySelector('input.chat-inspector-title-input')).not.toBeNull()

  act(() => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  expect(onRenameChat).toHaveBeenCalledTimes(1)
  expect(onRenameChat).toHaveBeenCalledWith('你好')
})

it('cancels on Escape without committing and without closing an open inspector panel', async () => {
  const onRenameChat = vi.fn()
  const { container } = await mountInspector({ chatTitle: 'Initial Title', onRenameChat })

  await act(async () => {
    container.querySelector<HTMLButtonElement>('button.chat-inspector-toggle')!.click()
    await Promise.resolve()
  })
  expect(container.querySelector('.chat-inspector')?.getAttribute('data-expanded')).toBe('true')

  act(() => {
    container.querySelector<HTMLButtonElement>('button.chat-inspector-title-button')!.click()
  })
  const input = container.querySelector<HTMLInputElement>('input.chat-inspector-title-input')!
  act(() => { setInputValue(input, 'Discarded Title') })
  act(() => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })

  expect(onRenameChat).not.toHaveBeenCalled()
  expect(container.querySelector('input.chat-inspector-title-input')).toBeNull()
  expect(container.querySelector('button.chat-inspector-title-button')?.textContent).toBe('Initial Title')
  expect(document.activeElement).toBe(container.querySelector('button.chat-inspector-title-button'))
  expect(container.querySelector('.chat-inspector')?.getAttribute('data-expanded')).toBe('true')
})

it('keeps the panel open and the draft unsaved when Escape cancels an IME composition', async () => {
  const onRenameChat = vi.fn()
  const { container } = await mountInspector({ chatTitle: 'Initial Title', onRenameChat })

  await act(async () => {
    container.querySelector<HTMLButtonElement>('button.chat-inspector-toggle')!.click()
    await Promise.resolve()
  })
  // jsdom has no layout; report the toggle as visible so Escape can dismiss the panel.
  const toggle = container.querySelector<HTMLButtonElement>('button.chat-inspector-toggle')!
  toggle.getClientRects = () => [new DOMRect(0, 0, 24, 24)] as unknown as DOMRectList

  act(() => {
    container.querySelector<HTMLButtonElement>('button.chat-inspector-title-button')!.click()
  })
  const input = container.querySelector<HTMLInputElement>('input.chat-inspector-title-input')!
  act(() => { setInputValue(input, 'Draft ni') })
  for (const composing of [{ isComposing: true }, { keyCode: 229 }]) {
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    for (const [name, value] of Object.entries(composing)) Object.defineProperty(escape, name, { value })
    act(() => { input.dispatchEvent(escape) })
    expect(escape.defaultPrevented).toBe(false)
    expect(container.querySelector('.chat-inspector')?.getAttribute('data-expanded')).toBe('true')
    expect(document.activeElement).toBe(input)
    expect(onRenameChat).not.toHaveBeenCalled()
  }

  // Outside the title editor a plain Escape still dismisses the panel.
  act(() => {
    toggle.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(container.querySelector('.chat-inspector')?.getAttribute('data-expanded')).not.toBe('true')
})

it('commits on blur when changed and ignores blank or unchanged titles', async () => {
  const onRenameChat = vi.fn()
  const { container } = await mountInspector({ chatTitle: 'Keep Me', onRenameChat })

  act(() => {
    container.querySelector<HTMLButtonElement>('button.chat-inspector-title-button')!.click()
  })
  const blankInput = container.querySelector<HTMLInputElement>('input.chat-inspector-title-input')!
  act(() => { setInputValue(blankInput, '   ') })
  act(() => { blankInput.blur() })
  expect(onRenameChat).not.toHaveBeenCalled()
  expect(container.querySelector('button.chat-inspector-title-button')?.textContent).toBe('Keep Me')

  act(() => {
    container.querySelector<HTMLButtonElement>('button.chat-inspector-title-button')!.click()
  })
  const renamedInput = container.querySelector<HTMLInputElement>('input.chat-inspector-title-input')!
  act(() => { setInputValue(renamedInput, 'Blurred Rename') })
  act(() => { renamedInput.blur() })
  expect(onRenameChat).toHaveBeenCalledTimes(1)
  expect(onRenameChat).toHaveBeenCalledWith('Blurred Rename')
})

it('renders a static title span when onRenameChat is omitted', async () => {
  const { container } = await mountInspector({ chatTitle: 'Read Only Title' })
  expect(container.querySelector('button.chat-inspector-title-button')).toBeNull()
  expect(container.querySelector('span.chat-inspector-title-chat')?.textContent).toBe('Read Only Title')
})

it('does not revert a host title update when blurring an untouched input', async () => {
  const onRenameChat = vi.fn()
  const { container, rerender } = await mountInspector({ chatTitle: 'New Chat', onRenameChat })

  act(() => {
    container.querySelector<HTMLButtonElement>('button.chat-inspector-title-button')!.click()
  })
  const input = container.querySelector<HTMLInputElement>('input.chat-inspector-title-input')!
  expect(input.value).toBe('New Chat')

  await rerender({ chatTitle: 'Generated Host Title', onRenameChat })
  act(() => { input.blur() })

  expect(onRenameChat).not.toHaveBeenCalled()
  expect(container.querySelector('button.chat-inspector-title-button')?.textContent).toBe('Generated Host Title')
})

it('retires optimistic titles once acknowledged so renaming back to the original title displays accurately', async () => {
  const onRenameChat = vi.fn()
  const { container, rerender } = await mountInspector({ chatTitle: 'Title A', onRenameChat })

  act(() => {
    container.querySelector<HTMLButtonElement>('button.chat-inspector-title-button')!.click()
  })
  const input = container.querySelector<HTMLInputElement>('input.chat-inspector-title-input')!
  act(() => { setInputValue(input, 'Title B') })
  act(() => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  expect(onRenameChat).toHaveBeenCalledWith('Title B')
  expect(container.querySelector('button.chat-inspector-title-button')?.textContent).toBe('Title B')

  // Host acknowledges 'Title B', then later renames back to 'Title A' via sidebar.
  await rerender({ chatTitle: 'Title B', onRenameChat })
  expect(container.querySelector('button.chat-inspector-title-button')?.textContent).toBe('Title B')

  await rerender({ chatTitle: 'Title A', onRenameChat })
  expect(container.querySelector('button.chat-inspector-title-button')?.textContent).toBe('Title A')
})

it('clears the pending optimistic title when renaming A -> B -> A before host delivery', async () => {
  const onRenameChat = vi.fn()
  const { container } = await mountInspector({ chatTitle: 'Title A', onRenameChat })

  act(() => {
    container.querySelector<HTMLButtonElement>('button.chat-inspector-title-button')!.click()
  })
  const firstInput = container.querySelector<HTMLInputElement>('input.chat-inspector-title-input')!
  act(() => { setInputValue(firstInput, 'Title B') })
  act(() => {
    firstInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  expect(container.querySelector('button.chat-inspector-title-button')?.textContent).toBe('Title B')

  // Before the host delivers 'Title B', rename inline back to 'Title A'.
  act(() => {
    container.querySelector<HTMLButtonElement>('button.chat-inspector-title-button')!.click()
  })
  const secondInput = container.querySelector<HTMLInputElement>('input.chat-inspector-title-input')!
  act(() => { setInputValue(secondInput, 'Title A') })
  act(() => {
    secondInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })

  expect(onRenameChat).toHaveBeenNthCalledWith(1, 'Title B')
  expect(onRenameChat).toHaveBeenNthCalledWith(2, 'Title A')
  expect(container.querySelector('button.chat-inspector-title-button')?.textContent).toBe('Title A')
})
