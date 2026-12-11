import * as React from 'react'

import { ExpandableResultListView } from '../../ExpandableResultListView'
import { ChatPathIcon } from '../../components/ChatPathIcon'
import type { ToolItem } from '@inspector/chat-core'
import { getDirectoryPath, getFileName } from '../helpers'
import { useToolHostContext } from '../ToolHostContext'

function extractFindPath(command: string): string {
  const match = command.match(/find\s+([^\s-][^\s]*)\s*/)
  return match?.[1] || '.'
}

function parseFoundFiles(output: string): string[] {
  if (!output) return []
  return output.split('\n').map((line) => line.trim()).filter((line) => line.length > 0)
}

export const FindTool: React.FC<{ item: ToolItem; payload: any }> = ({ item, payload }) => {
  const { isGlobalStreaming, shimmerStyle } = useToolHostContext()
  const active = (item.status === 'started' || item.status === 'streaming') && isGlobalStreaming
  const args = payload?.args ?? {}
  const result = payload?.result ?? {}
  const success = result?.success
  const error = result?.error ?? payload?.error

  const command: string = success?.command ?? args.command ?? ''
  const stdout: string = success?.stdout ?? ''
  const streamingOutput: string = payload?.streamingOutput ?? ''

  const searchPath = extractFindPath(command)

  const files = React.useMemo(() => {
    const output = active ? streamingOutput : stdout
    return parseFoundFiles(output)
  }, [active, streamingOutput, stdout])

  const title = active ? 'Finding' : 'Found'

  return (
    <ExpandableResultListView
      active={active}
      shimmerStyle={shimmerStyle}
      activeLabel={
        <>
          <span className="text-neutral-500 dark:text-neutral-400">{title}</span>
          <span className="text-neutral-400 dark:text-neutral-500"> in {searchPath}</span>
        </>
      }
      errorLabel={error ? (
        <>
          <span className="text-neutral-500 dark:text-neutral-400">Find failed</span>
          <span className="text-neutral-400 dark:text-neutral-500"> in {searchPath}</span>
        </>
      ) : undefined}
      emptyLabel={
        <>
          <span className="text-neutral-500 dark:text-neutral-400">{title}</span>
          <span className="text-neutral-400 dark:text-neutral-500"> 0 files in {searchPath}</span>
        </>
      }
      summaryLabel={
        <>
          <span className="text-neutral-500 dark:text-neutral-400">{title}</span>
          <span className="text-neutral-400 dark:text-neutral-500">
            {files.length} {files.length === 1 ? 'file' : 'files'}
          </span>
        </>
      }
      items={files.map((file, idx) => {
        const fileName = getFileName(file)
        const dirPath = getDirectoryPath(file)
        return {
          key: `${file}-${idx}`,
          leading: <ChatPathIcon path={file} className="size-3.5" />,
          primary: fileName,
          secondary: dirPath ?? undefined,
        }
      })}
    />
  )
}
