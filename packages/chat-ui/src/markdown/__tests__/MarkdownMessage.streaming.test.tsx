// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { MarkdownMessage } from '../MarkdownMessage'
import { MemoizedMarkdownMessage } from '../MemoizedMarkdownMessage'
import { AssistantParagraph } from '../AssistantParagraph'

vi.mock('@inspector/ui', () => ({ cn: (...values: unknown[]) => values.filter(Boolean).join(' ') }))
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

it('matches the full Markdown renderer for settled paragraphs and transitions to rich content', async () => {
  // A custom paragraph must always go through the parser, including its AST.
  const reference = {
    p(props: React.ComponentProps<typeof AssistantParagraph>) {
      expect(props.node?.type).toBe('element')
      return <AssistantParagraph {...props} />
    },
  }
  const container = document.createElement('div')
  const root = createRoot(container)
  try {
    for (const text of [
      '   A plain sentence.  ', 'Second version', 'Second edition',
      'École, e\u0301 and 漢字! مرحبا', '123', '   ', '    indented code',
      '1. ordered list', '   2. list', 'WWW.example.com', 'https://example.com',
      'someone@example.com', 'a &amp; b', '**bold**', 'two\n\nparagraphs',
      'inline `code`', 'a\tb', 'a\r\nb', 'a\u00a0b', 'Plain again.',
    ]) {
      await act(async () => root.render(<>
        <section><MemoizedMarkdownMessage id="candidate" text={text} /></section>
        <section><MemoizedMarkdownMessage id="reference" text={text} components={reference} /></section>
      </>))
      expect(container.children[0].innerHTML, text).toBe(container.children[1].innerHTML)
    }
  } finally {
    await act(async () => root.unmount())
  }
})

it('leaves completed thinking paragraphs alone when the last block grows', async () => {
  const container = document.createElement('div')
  const root = createRoot(container)
  const paragraph = vi.fn(({ children }: React.PropsWithChildren) => <p>{children}</p>)
  const components = { p: paragraph }
  const render = (tail: string) => act(async () => root.render(
    <MarkdownMessage text={'Complete.\n\n' + tail} variant="thinking" components={components} isStreaming />,
  ))
  try {
    await render('In')
    const first = container.querySelector('p')
    expect(first?.textContent).toBe('Complete.')
    paragraph.mockClear()
    await render('In progress')
    expect(container.textContent).toContain('In progress')
    expect(container.querySelector('p')).toBe(first)
    expect(paragraph).toHaveBeenCalledTimes(1)
  } finally {
    await act(async () => root.unmount())
  }
})

it('keeps long streaming code and glued closing prose correct through edits and settlement', async () => {
  const container = document.createElement('div')
  const root = createRoot(container)
  const block = 'Here is code:```ts\n' + 'const n = 1\n'.repeat(64)
  const render = (text: string, isStreaming = true) => act(async () => root.render(
    <MarkdownMessage text={text} isStreaming={isStreaming} />,
  ))
  try {
    await render(block)
    expect(container.querySelector('code')?.textContent).toContain('const n = 1')
    const edited = block.replaceAll('n = 1', 'n = 9') + '```Then more'
    for (const streaming of [true, false]) {
      await render(edited, streaming)
      expect(container.querySelector('code')?.textContent).toContain('const n = 9')
      expect(container.querySelector('code')?.textContent).not.toContain('Then more')
      expect(container.querySelector('p:last-child')?.textContent).toBe('Then more')
    }
  } finally {
    await act(async () => root.unmount())
  }
})

it('shows same-length replacements with the default assistant paragraph', async () => {
  const container = document.createElement('div')
  const root = createRoot(container)
  try {
    for (const text of ['Version 10', 'Version 50']) {
      await act(async () => root.render(<MemoizedMarkdownMessage id="answer" text={text} isStreaming />))
      expect(container.textContent).toBe(text)
    }
  } finally {
    await act(async () => root.unmount())
  }
})

it.each([
  ['list', '- Value 00'],
  ['table', '| Heading |\n| --- |\n| Value 00 |'],
  ['paragraph', 'Value 00'],
])('updates same-length corrections in each assistant %s', async (_, markdown) => {
  const { createAssistantMarkdownComponents } = await import('../assistantMarkdownComponents')
  for (const components of [createAssistantMarkdownComponents(), undefined]) {
    const container = document.createElement('div')
    const root = createRoot(container)
    try {
      for (const value of ['12', '34']) {
        const text = markdown.replace('00', value)
        await act(async () => root.render(
          <MemoizedMarkdownMessage id="answer" text={text} components={components} isStreaming />,
        ))
        expect(container.textContent).toContain('Value ' + value)
      }
    } finally {
      await act(async () => root.unmount())
    }
  }
})
