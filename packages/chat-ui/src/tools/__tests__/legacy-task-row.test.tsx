// @vitest-environment jsdom

import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolItem } from '@inspector/chat-core'

vi.mock('@lobehub/icons', () => ({ Claude: () => null }))

import { ExploreTool } from '../Explore'
import { ToolEventRenderer } from '../ToolEventRenderer'
import { ToolHostProvider } from '../ToolHostContext'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true

// The button's text without its aria-hidden parts (the brand glyph has an
// svg <title> that would otherwise end up in the name).
function nameOf(element: Element | null | undefined): string | undefined {
  if (!element) return undefined
  const copy = element.cloneNode(true) as Element
  copy.querySelectorAll('[aria-hidden="true"]').forEach((hidden) => hidden.remove())
  return copy.textContent ?? ''
}

// A subagent from the old `task` tool, as restored from a journal.
const task: ToolItem = {
  kind: 'tool',
  key: 'task',
  runId: 'run',
  callId: 'task-1',
  label: 'Running task',
  status: 'completed',
  toolName: 'Task',
  payload: { args: { description: 'Survey the repo', prompt: 'List the packages' } },
  contentHistory: [
    { type: 'thinking', content: 'Start with the workspace file.', startedAtMs: 1_000, completedAtMs: 4_000 },
    { type: 'tool', content: 'Read pnpm-workspace.yaml' },
    { type: 'text', content: 'Found **three** packages.' },
  ],
}

describe('legacy task rows', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    // The explore group's scroll view measures itself.
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  })

  function render(element: React.ReactElement) {
    act(() => {
      root.render(
        <ToolHostProvider value={{ isGlobalStreaming: false, pendingMcpToolCalls: [] }}>
          {element}
        </ToolHostProvider>,
      )
    })
  }

  function row() {
    return container.querySelector<HTMLButtonElement>('button[aria-expanded]')
  }

  function expectTaskRow() {
    const toggle = row()
    expect(nameOf(toggle)).toBe('Survey the repo')
    expect(toggle?.getAttribute('aria-expanded')).toBe('false')
    expect(container.textContent).not.toContain('pnpm-workspace.yaml')

    toggle!.focus()
    expect(document.activeElement).toBe(toggle)
    act(() => toggle!.click())
    expect(toggle!.getAttribute('aria-expanded')).toBe('true')
    const details = document.getElementById(toggle!.getAttribute('aria-controls')!)
    expect(details?.textContent).toContain('Thought for 3s')
    expect(details?.textContent).toContain('Start with the workspace file.')
    expect(details?.textContent).toContain('Read pnpm-workspace.yaml')
    expect(details?.querySelector('strong')?.textContent).toBe('three')

    act(() => toggle!.click())
    expect(toggle!.getAttribute('aria-expanded')).toBe('false')
    expect(container.textContent).not.toContain('pnpm-workspace.yaml')
  }

  it('shows a task as a subagent row that expands into what it did', () => {
    render(<ToolEventRenderer item={task} />)
    expectTaskRow()
  })

  it('does the same for an explore task inside an explore group', () => {
    const exploreTask = { ...task, payload: { args: { description: 'Survey the repo', subagent_type: 'Explore' } } }
    render(<ExploreTool items={[exploreTask]} />)
    expectTaskRow()
  })

  it('wraps long tool lines instead of cutting them off', () => {
    const command = 'Ran pnpm exec tsx --tsconfig tsconfig.test.json --test test/codex-bridge/codex-bridge.test.ts'
    render(<ToolEventRenderer item={{ ...task, contentHistory: [{ type: 'tool', content: command }] }} />)
    act(() => row()!.click())
    const details = document.getElementById(row()!.getAttribute('aria-controls')!)
    const line = [...details!.querySelectorAll('div')].findLast((element) => element.textContent === command)
    expect(line?.className).not.toContain('truncate')
    expect(line?.className).toContain('break-words')
  })

  it('keeps a task with no recorded activity as a plain row', () => {
    render(<ToolEventRenderer item={{ ...task, contentHistory: undefined }} />)
    expect(row()).toBeNull()
    expect(container.textContent).toContain('Survey the repo')
  })

  it('leaves newer subagent rows as one line', () => {
    render(<ToolEventRenderer item={{ ...task, toolName: 'Agent', label: 'Explore the repo' }} />)
    expect(row()).toBeNull()
    expect(container.textContent).toContain('Explore the repo')
  })
})
