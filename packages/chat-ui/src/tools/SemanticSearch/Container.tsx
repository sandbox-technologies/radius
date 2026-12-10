import * as React from 'react'

import { ExpandableResultListView } from '../../ExpandableResultListView'
import { ChatPathIcon } from '../../components/ChatPathIcon'
import type { ToolItem } from '@inspector/chat-core'
import { getDirectoryPath, getFileName } from '../helpers'
import { ShimmerText } from '../ShimmerText'
import { useToolHostContext } from '../ToolHostContext'

interface CodeResult {
  codeBlock: {
    relativeWorkspacePath: string
    range?: {
      startPosition?: { line: number; column: number }
      endPosition?: { line: number; column: number }
    }
    contents?: string
    detailedLines?: Array<{
      text: string
      lineNumber: number
      isSignature?: boolean
    }>
  }
  score: number
}

export const SemanticSearchTool: React.FC<{ item: ToolItem; payload: any }> = ({ item, payload }) => {
  const { isGlobalStreaming } = useToolHostContext()
  const active = (item.status === 'started' || item.status === 'streaming') && isGlobalStreaming
  const args = payload?.args
  const result = payload?.result
  const success = result?.success
  const error = result?.error ?? payload?.error

  const query = args?.query ?? ''

  const codeResults = React.useMemo<CodeResult[]>(() => {
    if (!success?.codeResults || !Array.isArray(success.codeResults)) return []
    return success.codeResults
  }, [success])

  return (
    <ExpandableResultListView
      active={active}
      activeLabel={<ShimmerText>Searching codebase</ShimmerText>}
      errorLabel={error ? (
        <div title={query}>
          <span>Searched</span>
          <span className="ml-1 inline-block max-w-[200px] truncate align-bottom text-neutral-400 dark:text-neutral-500">
            {query || 'codebase'}
          </span>
          <span className="ml-1">- failed</span>
        </div>
      ) : undefined}
      emptyLabel={
        <div title={query}>
          <span>Searched</span>
          <span className="ml-1 inline-block max-w-[200px] truncate align-bottom text-neutral-400 dark:text-neutral-500">
            {query || 'codebase'}
          </span>
          <span className="ml-1">- no results</span>
        </div>
      }
      summaryLabel={
        <>
          <span className="shrink-0 text-neutral-500 dark:text-neutral-400">Searched</span>
          <span className="ml-1 truncate text-neutral-400 dark:text-neutral-500">{query || 'codebase'}</span>
        </>
      }
      maxHeightClassName="max-h-48"
      items={codeResults.map((codeResult, idx) => {
        const filePath = codeResult.codeBlock?.relativeWorkspacePath ?? ''
        const fileName = getFileName(filePath)
        const dirPath = getDirectoryPath(filePath)
        const startLine = codeResult.codeBlock?.range?.startPosition?.line
        const endLine = codeResult.codeBlock?.range?.endPosition?.line
        const lineInfo = startLine != null && endLine != null ? `L${startLine + 1}-${endLine + 1}` : null
        const scorePercent = Math.round(codeResult.score * 100)
        return {
          key: `${filePath}-${idx}`,
          leading: <ChatPathIcon path={filePath} className="size-3.5" />,
          primary: fileName,
          secondary: lineInfo ? `${lineInfo}${dirPath ? ` ${dirPath}` : ''}` : (dirPath ?? undefined),
          trailing: scorePercent > 0 ? (
            <span className="rounded bg-neutral-200 px-1 py-px text-[8px] font-medium text-neutral-700 dark:bg-neutral-700 dark:text-neutral-200">
              {scorePercent}%
            </span>
          ) : undefined,
        }
      })}
    />
  )
}
