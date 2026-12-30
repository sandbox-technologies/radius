import * as React from 'react'

import { ToolDisclosureView } from '../../ToolDisclosureView'
import { ChatPathIcon } from '../../components/ChatPathIcon'
import { stripShellWrapper, type ToolItem } from '@inspector/chat-core'
import { useToolHostContext } from '../ToolHostContext'

interface LsEntry {
  name: string
  isDirectory: boolean
  permissions: string
  size: string
}

function parseLsOutput(output: string): LsEntry[] {
  if (!output) return []

  const lines = output.split('\n').filter((line) => line.trim())
  const entries: LsEntry[] = []
  let parsedDetailedFormat = false

  for (const line of lines) {
    if (line.startsWith('total ')) continue

    const match = line.match(/^([d\-lrwxsStT@+\.]+)\s+\d+\s+\S+\s+\S+\s+(\d+)\s+\S+\s+\d+\s+[\d:]+\s+(.+)$/)
    if (match) {
      parsedDetailedFormat = true
      const [, permissions, size, name] = match
      const isDirectory = permissions.startsWith('d')
      if (name === '.' || name === '..') continue
      entries.push({
        name,
        isDirectory,
        permissions,
        size: formatSize(parseInt(size, 10)),
      })
    }
  }

  if (!parsedDetailedFormat && entries.length === 0) {
    for (const line of lines) {
      if (line.startsWith('total ')) continue
      const names = line.split(/\s+/).filter((n) => n && n !== '.' && n !== '..')
      for (const name of names) {
        const isDir = name.endsWith('/')
        entries.push({
          name: isDir ? name.slice(0, -1) : name,
          isDirectory: isDir,
          permissions: '',
          size: '',
        })
      }
    }
  }

  return entries.sort((a, b) => {
    if (a.isDirectory && !b.isDirectory) return -1
    if (!a.isDirectory && b.isDirectory) return 1
    return a.name.localeCompare(b.name)
  })
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`
  // Round before choosing the unit, so a size just under 1M reads 1.0M, not 1024K.
  if (Math.round(bytes / 1024) < 1024) return `${(bytes / 1024).toFixed(0)}K`
  if (Number((bytes / (1024 * 1024)).toFixed(1)) < 1024) return `${(bytes / (1024 * 1024)).toFixed(1)}M`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)}G`
}

function extractLsPath(command: string): string {
  const tokens = stripShellWrapper(command).split(/\s+/).filter(Boolean)
  for (let index = tokens[0] === 'ls' ? 1 : 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (/^[|;&]/.test(token)) break
    // `2>/dev/null` is one token; `2> /dev/null` puts the target in the next one.
    if (/^\d*>/.test(token)) {
      if (/^\d*>&?$/.test(token)) index += 1
      continue
    }
    if (!token.startsWith('-')) return token
  }
  return '.'
}

function getDirectoryNameLocal(path: string): string {
  if (!path || path === '.') return '.'
  const parts = path.split('/').filter(Boolean)
  return parts.length > 0 ? parts[parts.length - 1] : path
}

export const BashLsTool: React.FC<{ item: ToolItem; payload: any }> = ({ item, payload }) => {
  const { isGlobalStreaming, shimmerStyle } = useToolHostContext()
  const active = (item.status === 'started' || item.status === 'streaming') && isGlobalStreaming
  const args = payload?.args ?? {}
  const result = payload?.result ?? {}
  const success = result?.success
  const error = result?.error

  const command: string = success?.command ?? args.command ?? ''
  const stdout: string = success?.stdout ?? success?.text ?? ''
  const streamingOutput: string = payload?.streamingOutput ?? ''

  const lsPath = extractLsPath(command)
  const directoryName = getDirectoryNameLocal(lsPath)

  const entries = React.useMemo(() => {
    const output = active ? streamingOutput : stdout
    return parseLsOutput(output)
  }, [active, streamingOutput, stdout])

  const fileCount = entries.filter((e) => !e.isDirectory).length
  const dirCount = entries.filter((e) => e.isDirectory).length

  const title = active ? 'Listing' : 'Listed'

  const summaryParts: string[] = []
  if (fileCount > 0) summaryParts.push(`${fileCount} ${fileCount === 1 ? 'file' : 'files'}`)
  if (dirCount > 0) summaryParts.push(`${dirCount} ${dirCount === 1 ? 'folder' : 'folders'}`)
  const summaryText = summaryParts.join(', ') || '0 items'

  return (
    <ToolDisclosureView
      active={active}
      activeLabel={
        <>
          <span className="text-neutral-500 dark:text-neutral-400">{title}</span>
          <span className="text-neutral-400 dark:text-neutral-500"> {directoryName}</span>
        </>
      }
      summaryLabel={
        error ? (
          <>
            <span className="text-neutral-500 dark:text-neutral-400">ls failed</span>
            <span className="text-neutral-400 dark:text-neutral-500"> {directoryName}</span>
          </>
        ) : (
          <>
            <span className="text-neutral-500 dark:text-neutral-400">{title}</span>
            <span className="text-neutral-400 dark:text-neutral-500">
              {entries.length === 0
                ? ` 0 items in ${directoryName}`
                : ` ${summaryText} in ${directoryName}`}
            </span>
          </>
        )
      }
      details={
        !error && entries.length > 0 ? (
          <div className="ml-5 space-y-1 pl-1 text-xs">
            {entries.map((entry, idx) => {
              return (
                <div
                  key={`${entry.name}-${idx}`}
                  className="flex items-center justify-between text-xs leading-5 text-neutral-600 dark:text-neutral-400"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-0.5">
                    <ChatPathIcon path={entry.name} kind={entry.isDirectory ? 'folder' : 'file'} className="size-3.5" />
                    <span className={entry.isDirectory ? 'truncate font-medium' : 'truncate'}>{entry.name}</span>
                  </div>
                  {entry.isDirectory ? null : (
                    <span className="ml-2 shrink-0 text-[10px] text-neutral-400 dark:text-neutral-500">{entry.size}</span>
                  )}
                </div>
              )
            })}
          </div>
        ) : undefined
      }
      shimmerStyle={shimmerStyle}
      detailsClassName="mt-2"
    />
  )
}
