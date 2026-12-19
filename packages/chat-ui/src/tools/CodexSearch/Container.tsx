import * as React from 'react'

import { ExpandableResultListView } from '../../ExpandableResultListView'
import { ChatPathIcon } from '../../components/ChatPathIcon'
import { searchQueryFromShellCommand, type ToolItem } from '@inspector/chat-core'
import { getDirectoryPath, getFileName, type CodexSearchPayloadShape } from '../helpers'
import { useToolHostContext } from '../ToolHostContext'

export type CodexSearchPayload = CodexSearchPayloadShape

function parseSearchOutput(output: string): Array<{ file: string; line: number; content: string }> {
  const matches: Array<{ file: string; line: number; content: string }> = []
  const lines = output.split('\n').filter((line) => line.trim())

  for (const line of lines) {
    if (line.includes('Operation not permitted') || line.includes('shellenv.sh')) continue

    const match = line.match(/^(.+?):(\d+)[:|-](.*)$/)
    if (match) {
      matches.push({
        file: match[1],
        line: parseInt(match[2], 10),
        content: match[3],
      })
    }
  }

  return matches
}

function groupMatchesByFile(matches: Array<{ file: string; line: number; content: string }>): Map<string, number> {
  const grouped = new Map<string, number>()
  for (const match of matches) {
    const count = grouped.get(match.file) ?? 0
    grouped.set(match.file, count + 1)
  }
  return grouped
}

export const CodexSearchTool: React.FC<{ item: ToolItem; payload: CodexSearchPayload }> = ({ item, payload }) => {
  const { isGlobalStreaming, shimmerStyle } = useToolHostContext()
  const active = (item.status === 'started' || item.status === 'streaming') && isGlobalStreaming
  const args = payload?.args
  const result = payload?.result
  const success = result?.success
  const error = result?.error

  const command = success?.command ?? args?.command ?? ''
  // codex sends the query it searched for, so the command is only parsed as a fallback
  const pattern = args?.query ?? searchQueryFromShellCommand(command)

  const output = React.useMemo(() => {
    const streamingOutput = payload?.streamingOutput ?? ''
    // The completed aggregate is authoritative, even when it is empty.
    const rawOutput = active ? streamingOutput : (success?.stdout ?? streamingOutput)
    return rawOutput
      .split('\n')
      .filter((line) => !line.includes('Operation not permitted') && !line.includes('shellenv.sh'))
      .join('\n')
      .trim()
  }, [active, payload?.streamingOutput, success?.stdout])

  const matches = React.useMemo(() => parseSearchOutput(output), [output])
  const fileGroups = React.useMemo(() => groupMatchesByFile(matches), [matches])

  const title = active ? 'Searching' : 'Searched'
  const hasResults = matches.length > 0
  const isCompleted = item.status === 'completed'

  return (
    <ExpandableResultListView
      active={active}
      shimmerStyle={shimmerStyle}
      activeLabel={
        <>
          <span className="text-neutral-500 dark:text-neutral-400">{title}</span>
          {pattern ? <span className="text-neutral-400 dark:text-neutral-500">&quot;{pattern}&quot;</span> : null}
        </>
      }
      errorLabel={
        error ? (
          <>
            <span className="text-neutral-500 dark:text-neutral-400">Search failed</span>
            {pattern ? <span className="text-neutral-400 dark:text-neutral-500">&quot;{pattern}&quot;</span> : null}
          </>
        ) : undefined
      }
      emptyLabel={
        !hasResults && isCompleted ? (
          <>
            <span className="text-neutral-500 dark:text-neutral-400">{title}</span>
            {pattern ? <span className="text-neutral-400 dark:text-neutral-500">&quot;{pattern}&quot;</span> : null}
            <span className="italic text-neutral-400 dark:text-neutral-500">— no matches found</span>
          </>
        ) : (
          <>
            <span className="text-neutral-500 dark:text-neutral-400">{title}</span>
            {pattern ? <span className="text-neutral-400 dark:text-neutral-500">&quot;{pattern}&quot;</span> : null}
          </>
        )
      }
      summaryLabel={
        <>
          <span className="text-neutral-500 dark:text-neutral-400">{title}</span>
          {pattern ? <span className="text-neutral-400 dark:text-neutral-500">&quot;{pattern}&quot;</span> : null}
          <span className="text-neutral-400 dark:text-neutral-500">
            — {matches.length} match{matches.length !== 1 ? 'es' : ''} in {fileGroups.size} file{fileGroups.size !== 1 ? 's' : ''}
          </span>
        </>
      }
      items={Array.from(fileGroups.entries()).map(([file, count], idx) => {
        const fileName = getFileName(file)
        const dirPath = getDirectoryPath(file)

        return {
          key: `${file}-${idx}`,
          leading: <ChatPathIcon path={file} className="size-3.5" />,
          primary: fileName,
          secondary: dirPath ?? undefined,
          trailing: count > 0 ? (
            <span className="rounded bg-neutral-200 px-1 py-0.5 text-[11px] font-medium text-neutral-700 dark:bg-neutral-700 dark:text-neutral-200">
              {count}
            </span>
          ) : undefined,
        }
      })}
      maxHeightClassName="max-h-64"
    />
  )
}
