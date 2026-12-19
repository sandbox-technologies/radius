// @vitest-environment jsdom

import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolItem } from '@inspector/chat-core'

vi.mock('@lobehub/icons', () => ({ Claude: () => null }))

import { SharedAgentItemRenderer } from '../../agent-items/SharedAgentItemRenderer'
import { ToolEventRenderer } from '../ToolEventRenderer'
import { ToolHostProvider } from '../ToolHostContext'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true

function todoWrite(todos: Array<{ id: string; content: string; status: string }>, extra: Partial<ToolItem> = {}): ToolItem {
  return {
    kind: 'tool',
    key: 'todo',
    runId: 'run',
    callId: 'todo',
    label: 'Planning',
    status: 'completed',
    toolName: 'TodoWrite',
    payload: { args: { todos } },
    ...extra,
  }
}

// Codex plan with every status spelling the harnesses send.
const plan = todoWrite([
  { id: '1', content: 'Read the issue', status: 'TODO_STATUS_COMPLETED' },
  { id: '2', content: 'Write the fix', status: 'inProgress' },
  { id: '3', content: 'Open the PR', status: 'pending' },
  { id: '4', content: 'Skip the docs', status: 'cancelled' },
])

describe('todo updates outside the plan pill', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  function render(element: React.ReactElement, isGlobalStreaming = false) {
    act(() => {
      root.render(
        <ToolHostProvider value={{ isGlobalStreaming, pendingMcpToolCalls: [] }}>
          {element}
        </ToolHostProvider>,
      )
    })
  }

  function row() {
    return container.querySelector<HTMLButtonElement>('button[aria-expanded]')
  }

  function steps() {
    return Array.from(container.querySelectorAll('li')).map(
      (step) => `${step.getAttribute('data-plan-step-status')} ${step.textContent}`,
    )
  }

  function expectPlanRow(label: string) {
    const toggle = row()
    expect(toggle?.textContent).toBe(label)
    expect(toggle?.getAttribute('aria-expanded')).toBe('false')
    expect(steps()).toEqual([])

    toggle!.focus()
    expect(document.activeElement).toBe(toggle)
    act(() => toggle!.click())
    expect(toggle!.getAttribute('aria-expanded')).toBe('true')
    const list = document.getElementById(toggle!.getAttribute('aria-controls')!)
    expect(list?.tagName).toBe('OL')
    // The steps line up with the row's own icon instead of being indented.
    expect(list?.className).not.toMatch(/\b(pl|ml|ps|ms)-/)
    expect(steps()).toEqual([
      'completed Read the issue',
      'in_progress Write the fix',
      'pending Open the PR',
      'cancelled Skip the docs',
    ])

    act(() => toggle!.click())
    expect(toggle!.getAttribute('aria-expanded')).toBe('false')
    expect(steps()).toEqual([])
  }

  it('shows a TodoWrite call as one expandable plan row', () => {
    render(<ToolEventRenderer item={plan} />)
    expectPlanRow('Updated plan · Write the fix')
  })

  it('uses the same row in SharedAgentItemRenderer', () => {
    render(<SharedAgentItemRenderer item={plan} />)
    expectPlanRow('Updated plan · Write the fix')
  })

  it('counts finished steps when nothing is in progress', () => {
    render(<ToolEventRenderer item={todoWrite([
      { id: '1', content: 'Read the issue', status: 'TODO_STATUS_COMPLETED' },
      { id: '2', content: 'Write the fix', status: 'pending' },
    ])} />)
    expect(row()?.textContent).toBe('Updated plan · 1 of 2 done')
  })

  it('leaves the count off a merge update that lists only some steps', () => {
    render(<ToolEventRenderer item={todoWrite([], {
      payload: {
        args: { merge: true, todos: [{ id: '1', content: 'Read the issue', status: 'completed' }] },
        result: { success: { todos: [{ id: '1', content: 'Read the issue', status: 'completed' }], totalCount: 3 } },
      },
    })} />)
    expect(row()?.textContent).toBe('Updated plan')
    act(() => row()!.click())
    expect(steps()).toEqual(['completed Read the issue'])
  })

  it('says Updating plan while the call is still running', () => {
    render(<ToolEventRenderer item={{ ...plan, status: 'started' }} />, true)
    expect(row()?.textContent).toBe('Updating plan · Write the fix')
  })

  it('renders nothing for a running call that has no todos yet', () => {
    render(<ToolEventRenderer item={todoWrite([], { status: 'started' })} />, true)
    expect(container.textContent).toBe('')
  })
})
