import * as React from 'react'

import { ExpandableResultListView } from '../../ExpandableResultListView'
import { ChatPathIcon } from '../../components/ChatPathIcon'
import type { ToolItem } from '@inspector/chat-core'
import { getDirectoryPath, getFileName } from '../helpers'
import { useToolHostContext } from '../ToolHostContext'

type GrepWorkspaceResult = {
  content?: { matches?: Array<{ file: string; matches?: Array<{ isContextLine?: boolean }> }> }
  files?: { files?: string[] }
}

function collectGrepMatches(workspaceResults: Record<string, GrepWorkspaceResult> | undefined) {
  if (!workspaceResults) return []
  const aggregated: Array<{ file: string; matchCount: number }> = []
  for (const content of Object.values(workspaceResults)) {
    if (content?.content?.matches) {
      for (const match of content.content.matches) {
        const matchCount = (match.matches ?? []).filter((line) => !line.isContextLine).length
        aggregated.push({ file: match.file, matchCount })
      }
    } else if (content?.files?.files) {
      for (const file of content.files.files) {
        aggregated.push({ file, matchCount: 0 })
      }
    }
  }
  return aggregated
}

export const GrepTool: React.FC<{ item: ToolItem; payload: any }> = ({ item, payload }) => {
  const { isGlobalStreaming, shimmerStyle } = useToolHostContext()
  const active = (item.status === 'started' || item.status === 'streaming') && isGlobalStreaming
  const args = payload?.args
  const result = payload?.result
  const success = result?.success
  const error = result?.error ?? payload?.error

  const pattern = args?.pattern ?? ''
  const path = args?.path ?? ''
  const flags: string[] = []
  if (args?.caseInsensitive) flags.push('i')
  if (args?.multiline) flags.push('m')

  const workspaceResults = success?.workspaceResults
  const matches = React.useMemo(() => collectGrepMatches(workspaceResults), [workspaceResults])

  const title = active ? 'Grepping' : 'Grepped'
  const patternLabel = pattern ? <span className="text-neutral-400 dark:text-neutral-500"> {pattern}</span> : null

  return (
    <ExpandableResultListView
      active={active}
      shimmerStyle={shimmerStyle}
      activeLabel={
        <>
          <span className="text-neutral-500 dark:text-neutral-400">{title}</span>
          {patternLabel}
          {path ? <span className="text-neutral-400 dark:text-neutral-500"> {path}</span> : null}
          {flags.length > 0 ? (
            <span className="text-neutral-400 dark:text-neutral-500"> [{flags.join('')}]</span>
          ) : null}
        </>
      }
      errorLabel={error ? (
        <>
          <span className="text-neutral-500 dark:text-neutral-400">Grep failed</span>
          {patternLabel}
        </>
      ) : undefined}
      emptyLabel={
        <>
          <span className="text-neutral-500 dark:text-neutral-400">{title}</span>
          {patternLabel}
        </>
      }
      summaryLabel={
        <>
          <span className="text-neutral-500 dark:text-neutral-400">{title}</span>
          {pattern ? <span className="text-neutral-400 dark:text-neutral-500">{pattern}</span> : null}
        </>
      }
      items={matches.map((match, idx) => {
        const fileName = getFileName(match.file)
        const dirPath = getDirectoryPath(match.file)
        return {
          key: `${match.file}-${idx}`,
          leading: <ChatPathIcon path={match.file} className="size-3.5" />,
          primary: fileName,
          secondary: dirPath ?? undefined,
          trailing: match.matchCount > 0 ? (
            <span className="rounded bg-neutral-200 px-1.5 py-0.5 text-[9px] font-medium text-neutral-700 dark:bg-neutral-700 dark:text-neutral-200">
              {match.matchCount}
            </span>
          ) : undefined,
        }
      })}
    />
  )
}
