import * as React from 'react'

import { BoundedStreamView } from '../../components/BoundedStreamView'
import { ToolDisclosureView } from '../../ToolDisclosureView'
import type { ToolItem } from '@inspector/chat-core'
import { BashExploreTool as BashExploreView } from '../BashExplore'
import { GrepTool as GrepView } from '../Grep'
import { LsTool as LsView } from '../Ls'
import { SubagentTool } from '../Subagent'
import {
  detectToolTypeForItem,
  getFileName,
  isBashExploreCommand,
  isExploreTask,
} from '../helpers'
import { useToolHostContext } from '../ToolHostContext'

const MAX_HEIGHT = 200

type ExploreViewProps = {
  items: ToolItem[]
  optimisticActive?: boolean
}

type ExploreToolType = 'grep' | 'read' | 'ls' | 'bash_explore' | 'task_explore' | 'unknown'

function getExploreToolType(item: ToolItem): ExploreToolType {
  const toolType = detectToolTypeForItem(item)
  if (toolType === 'grep') return 'grep'
  // `skill` groups like `read`: skill loads were classified as plain reads
  // before the kind existed, and their explore-view coalescing must not change.
  if (toolType === 'read' || toolType === 'skill') return 'read'
  if (toolType === 'ls') return 'ls'
  if (toolType === 'terminal' && isBashExploreCommand(item.payload)) return 'bash_explore'
  if (isExploreTask(item.toolName, item.payload)) return 'task_explore'
  return 'unknown'
}

function getFileNameFromToolItem(item: ToolItem): string {
  const payload = item.payload as any
  const result = payload?.result
  const success = result?.success
  const args = payload?.args

  const path =
    success?.path ?? args?.path ?? args?.file_path ?? args?.target_file ?? ''
  return getFileName(path)
}

type CoalescedGroup = {
  type: ExploreToolType
  items: ToolItem[]
  key: string
}

function coalesceItems(items: ToolItem[]): CoalescedGroup[] {
  const groups: CoalescedGroup[] = []
  for (const item of items) {
    const itemType = getExploreToolType(item)
    const lastGroup = groups[groups.length - 1]
    if (itemType === 'read' && lastGroup?.type === 'read') {
      lastGroup.items.push(item)
    } else {
      groups.push({
        type: itemType,
        items: [item],
        key: `group-${item.key}`,
      })
    }
  }
  return groups
}

const CoalescedReadView: React.FC<{ items: ToolItem[] }> = ({ items }) => {
  const { isGlobalStreaming, shimmerStyle } = useToolHostContext()
  const isActive = items.some((item) => item.status === 'started' || item.status === 'streaming') && isGlobalStreaming

  const fileNames = React.useMemo(() => {
    const names = items.map(getFileNameFromToolItem).filter(Boolean)
    return [...new Set(names)]
  }, [items])

  const displayText = fileNames.length > 0 ? fileNames.join(', ') : 'files'
  const title = isActive ? 'Reading' : 'Read'

  return (
    <div className="flex items-center gap-1.5 text-neutral-600 dark:text-neutral-300">
      {isActive ? (
        <span className="font-medium" style={shimmerStyle}>
          <span className="text-neutral-500 dark:text-neutral-400">{title}</span>
          <span className="text-neutral-400 dark:text-neutral-500"> {displayText}</span>
        </span>
      ) : (
        <>
          <span className="font-medium text-neutral-500 dark:text-neutral-400">{title}</span>
          <span className="font-medium text-neutral-400 dark:text-neutral-500">{displayText}</span>
        </>
      )}
    </div>
  )
}

export const ExploreTool: React.FC<ExploreViewProps> = ({ items, optimisticActive }) => {
  const { isGlobalStreaming, shimmerStyle } = useToolHostContext()
  const isActive = React.useMemo(() => {
    const localActive = optimisticActive ? true : items.some((i) => i.status === 'started' || i.status === 'streaming')
    return localActive && isGlobalStreaming
  }, [items, optimisticActive, isGlobalStreaming])

  const coalescedGroups = React.useMemo(() => coalesceItems(items), [items])

  const renderGroup = (group: CoalescedGroup) => {
    if (group.type === 'read') {
      return <CoalescedReadView key={group.key} items={group.items} />
    }

    return group.items.map((item) => {
      const payload: any = item.payload

      switch (group.type) {
        case 'grep':
          return <GrepView key={item.key} item={item} payload={payload} />
        case 'ls':
          return <LsView key={item.key} item={item} payload={payload} />
        case 'bash_explore':
          return <BashExploreView key={item.key} item={item} payload={payload} />
        case 'task_explore':
          return <SubagentTool key={item.key} item={item} payload={payload} />
        default:
          return null
      }
    })
  }

  if (!items.length) return null

  return (
    <ToolDisclosureView
      active={isActive}
      activeLabel={
        <span className="font-medium">
          <span className="text-neutral-500 dark:text-neutral-400">Exploring</span>
        </span>
      }
      summaryLabel={
        <span className="font-medium text-neutral-500 dark:text-neutral-400">Explored</span>
      }
      details={
        <BoundedStreamView
          active={isActive}
          maxHeight={MAX_HEIGHT}
          className="space-y-0.5 pl-3 text-xs text-neutral-800 dark:text-neutral-100 scrollbar-hide"
        >
          {coalescedGroups.map(renderGroup)}
        </BoundedStreamView>
      }
      className="flex items-center gap-1.5 text-neutral-600 dark:text-neutral-300"
      detailsClassName="mt-1"
      shimmerStyle={shimmerStyle}
    />
  )
}
