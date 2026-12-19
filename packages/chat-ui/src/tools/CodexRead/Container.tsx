import * as React from 'react'

import { ReadToolPresentation as ReadToolView } from '../Read'
import { readFromShellCommand, shellArgPath, type ToolItem } from '@inspector/chat-core'
import { getFileName } from '../helpers'
import { isMemoryFilePath } from '../../helpers/memoryDisplay'
import { useToolHostContext } from '../ToolHostContext'

function filterSandboxNoise(output: string): string {
  if (!output) return output
  const noisePatterns = [
    /^.*brew\.sh:.*cannot create temp file for here document.*$/gm,
    /^.*shellenv\.sh:.*\/bin\/ps: Operation not permitted.*$/gm,
    /^.*Operation not permitted.*$/gm,
  ]
  let filtered = output
  for (const pattern of noisePatterns) {
    filtered = filtered.replace(pattern, '')
  }
  return filtered.replace(/\n{3,}/g, '\n\n').trim()
}

function countLines(output: string): number {
  if (!output) return 0
  return output.split('\n').length
}

export const CodexReadTool: React.FC<{ item: ToolItem; payload: any }> = ({ item, payload }) => {
  const { isGlobalStreaming, shimmerStyle } = useToolHostContext()
  const active = (item.status === 'started' || item.status === 'streaming') && isGlobalStreaming

  const args = payload?.args ?? {}
  const result = payload?.result?.success ?? {}
  const streamingOutput = payload?.streamingOutput ?? ''

  const command = result?.command ?? args?.command ?? ''

  // Completion can restore an early prefix omitted from output deltas.
  const rawOutput = active ? streamingOutput : (result?.stdout ?? streamingOutput)
  const output = filterSandboxNoise(rawOutput)
  // codex sends the path it read, so the command is only parsed as a fallback
  const shellRead = readFromShellCommand(command)
  const filePath = shellArgPath(args) ?? shellRead?.file ?? ''
  const isMemoryRead = isMemoryFilePath(filePath) || isMemoryFilePath(command)
  const fileName = isMemoryRead ? 'memory' : getFileName(filePath) || 'file'
  const lineRange = shellRead?.lineRange
  const lineCount = countLines(output)

  return (
    <ReadToolView
      active={active}
      path={isMemoryRead ? '' : filePath}
      displayName={fileName}
      range={
        !isMemoryRead && lineRange?.start && lineRange?.end
          ? { startLine: lineRange.start, endLine: lineRange.end }
          : undefined
      }
      meta={!isMemoryRead && !lineRange && !active && lineCount > 0 ? { totalLines: lineCount } : undefined}
      shimmerStyle={shimmerStyle}
      className={isMemoryRead ? 'flex min-w-0 items-center gap-1.5 text-sm leading-6 text-(--browser-chrome-icon)' : undefined}
    />
  )
}
