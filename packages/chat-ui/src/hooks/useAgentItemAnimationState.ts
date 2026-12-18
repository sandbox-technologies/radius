import * as React from 'react'

type AnimationItem = {
  kind: string
  key?: string
  segmentId?: string
  callId?: string
  items?: readonly AnimationItem[]
}

const MAX_SETTLED_ITEMS = 20_000

function itemIdentity(item: AnimationItem): string {
  const nestedCallId = item.items?.find(child => child.callId)?.callId
  return `${item.kind}:${item.segmentId ?? item.callId ?? nestedCallId ?? item.key ?? ''}`
}

export function createAgentItemAnimationState() {
  const settledItems = new Set<string>()
  let suspended: boolean | undefined

  const remember = (item: AnimationItem) => {
    if (settledItems.size < MAX_SETTLED_ITEMS) settledItems.add(itemIdentity(item))
  }

  const settle = (items: readonly AnimationItem[]) => {
    for (const item of items) {
      remember(item)
      if (item.items) settle(item.items)
    }
  }

  return {
    update<Item extends AnimationItem>(
      runs: readonly { items: readonly Item[] }[],
      nextSuspended: boolean,
    ) {
      if (suspended === undefined || suspended !== nextSuspended) {
        for (const run of runs) {
          settle(run.items)
        }
      }
      suspended = nextSuspended
    },
    shouldAnimate(item: AnimationItem) {
      return suspended === false && settledItems.size < MAX_SETTLED_ITEMS && !settledItems.has(itemIdentity(item))
    },
    remember,
  }
}

export type AgentItemAnimationState = ReturnType<typeof createAgentItemAnimationState>

export function useAgentItemAnimationState<Item extends AnimationItem>(
  runs: readonly { items: readonly Item[] }[],
  suspended: boolean,
): AgentItemAnimationState {
  const [state] = React.useState(createAgentItemAnimationState)
  state.update(runs, suspended)
  return state
}
