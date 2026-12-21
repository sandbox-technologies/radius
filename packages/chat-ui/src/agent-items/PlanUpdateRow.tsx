import * as React from 'react'
import { ChevronRight, Circle, CircleCheck, CircleMinus, ListTodo, LoaderCircle } from 'lucide-react'
import { normalizePlanStepStatus, type PlanStepStatus, type ToolItem } from '@inspector/chat-core'

import { useToolHostContext } from '../tools/ToolHostContext'

type PlanTodo = { id?: string; content?: string; status?: unknown }

/** The todo list of a TodoWrite / TodoRead / CodexPlan call. */
export function planTodosFromPayload(payload: unknown): { todos: PlanTodo[]; totalCount: number } {
  const { args, result } = (payload ?? {}) as {
    args?: { todos?: unknown }
    result?: { success?: { todos?: unknown; totalCount?: unknown } }
  }
  const raw = result?.success?.todos ?? args?.todos
  const todos = Array.isArray(raw) ? raw.filter((todo): todo is PlanTodo => Boolean(todo) && typeof todo === 'object') : []
  const totalCount = result?.success?.totalCount
  return { todos, totalCount: typeof totalCount === 'number' ? totalCount : todos.length }
}

function StepIcon({ status, active }: { status: PlanStepStatus; active: boolean }) {
  const className = 'size-3.5 shrink-0 text-current'
  if (status === 'completed') return <CircleCheck aria-hidden="true" className={className} />
  if (status === 'cancelled') return <CircleMinus aria-hidden="true" className={className} />
  if (status === 'in_progress') {
    return <LoaderCircle aria-hidden="true" className={`${className} ${active ? 'animate-spin [animation-duration:900ms]' : ''}`} />
  }
  return <Circle aria-hidden="true" className={className} />
}

/**
 * A todo/plan update in the transcript. The main chat moves these into the
 * plan pill; anywhere else (subagent pages, the fallback renderer) they show
 * as one row that expands into the steps, with the plan pill's icons.
 */
export function PlanUpdateRow({ item, isStreaming }: { item: ToolItem; isStreaming: boolean }) {
  const { shimmerStyle } = useToolHostContext()
  const [expanded, setExpanded] = React.useState(false)
  const stepsId = React.useId()
  const { todos, totalCount } = planTodosFromPayload(item.payload)
  const active = isStreaming && (item.status === 'started' || item.status === 'streaming')
  if (active && todos.length === 0) return null

  const steps = todos.map((todo) => ({ ...todo, status: normalizePlanStepStatus(todo.status) }))
  const current = steps.find((step) => step.status === 'in_progress')
  const doneCount = steps.filter((step) => step.status === 'completed').length
  // A merge update only lists the steps it changed, so a count of those
  // would read like progress on the whole plan.
  const detail = current?.content
    || (steps.length > 0 && steps.length === totalCount ? `${doneCount} of ${totalCount} done` : '')
  const label = `${active ? 'Updating plan' : 'Updated plan'}${detail ? ` · ${detail}` : ''}`

  const text = (
    <span className="min-w-0 truncate text-sm leading-5" style={active ? shimmerStyle : undefined}>
      {label}
    </span>
  )

  if (steps.length === 0) {
    return (
      <div className="inline-flex w-fit max-w-full items-center gap-1 self-start leading-5 text-neutral-400 dark:text-neutral-500">
        <ListTodo aria-hidden="true" className="size-3.5 shrink-0 opacity-75" />
        {text}
      </div>
    )
  }

  return (
    <div className="flex w-fit max-w-full flex-col self-start text-neutral-400 dark:text-neutral-500">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={expanded ? stepsId : undefined}
        className="group/plan-row inline-flex max-w-full cursor-pointer items-center gap-1 rounded text-left leading-5 hover:text-neutral-600 focus-visible:outline focus-visible:outline-2 dark:hover:text-neutral-300"
        onClick={() => setExpanded((open) => !open)}
      >
        <ListTodo aria-hidden="true" className="size-3.5 shrink-0 opacity-75" />
        {text}
        <ChevronRight
          aria-hidden="true"
          strokeWidth={1.8}
          className={`size-3.5 shrink-0 transition duration-[var(--interaction-duration,80ms)] motion-reduce:transition-none ${expanded ? 'rotate-90 opacity-60' : 'opacity-0 group-hover/plan-row:opacity-100 group-focus-visible/plan-row:opacity-100'}`}
        />
      </button>
      {expanded ? (
        <ol id={stepsId} className="mt-0.5 flex flex-col gap-0.5">
          {steps.map((step, index) => (
            <li key={step.id ?? index} className="flex min-w-0 items-start gap-1 text-sm leading-5" data-plan-step-status={step.status}>
              <span className="flex h-5 items-center">
                <StepIcon status={step.status} active={active} />
              </span>
              <span className={`min-w-0 break-words ${step.status === 'cancelled' ? 'line-through' : ''}`}>
                {step.content}
              </span>
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  )
}
