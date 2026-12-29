import * as React from 'react'

import { ToolDisclosureView } from '../../ToolDisclosureView'
import { ChatPathIcon } from '../../components/ChatPathIcon'
import { stripShellWrapper, type ToolItem } from '@inspector/chat-core'
import { getDirectoryName } from '../helpers'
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

function extractPathFromCommand(command: string, cwd?: string): string {
  const inner = stripShellWrapper(command)
  if (/^\s*pwd\s*$/.test(inner)) return cwd ?? '.'
  const lsMatch = inner.match(/\bls\s+(?:-[a-zA-Z]+\s+)*(.+)$/)
  if (lsMatch) return lsMatch[1].trim()
  const treeMatch = inner.match(/\btree\s+(?:-[a-zA-Z]+\s+)*(.+)$/)
  if (treeMatch) return treeMatch[1].trim()
  return cwd ?? '.'
}

// True when an `ls` segment passes -F in its leading short-flag tokens.
// Token-based rather than one regex, which backtracks polynomially on input
// like `ls -FFFF...` (CodeQL js/polynomial-redos).
function lsUsesClassifyFlag(inner: string): boolean {
  return inner.split(';').some((segment) => {
    const tokens = segment.trim().split(/\s+/u)
    if (tokens[0] !== 'ls') return false
    for (const token of tokens.slice(1)) {
      if (!/^-[A-Za-z]+$/u.test(token)) return false
      if (token.includes('F')) return true
    }
    return false
  })
}

interface FileEntry {
  name: string
  isDirectory: boolean
}

const COMMON_DIRECTORY_NAMES = new Set([
  'node_modules', 'src', 'lib', 'dist', 'build', 'public', 'assets', 'components',
  'pages', 'app', 'api', 'utils', 'hooks', 'styles', 'tests', '__tests__', 'spec',
  'docs', 'config', 'scripts', 'bin', 'vendor', 'packages',
])

function parseLsOutput(output: string, classify: boolean): FileEntry[] {
  const names = output.split('\n').map((line) => line.trim()).filter(Boolean)
  const hasDirectoryMarkers = classify || names.some((name) => name.endsWith('/'))
  return names.map((name) => ({
    // A trailing slash is the only indicator that cannot be part of a filename.
    name: name.replace(/\/$/u, ''),
    isDirectory: name.endsWith('/') || (!hasDirectoryMarkers
      && (COMMON_DIRECTORY_NAMES.has(name.toLowerCase()) || (!name.includes('.') && !name.startsWith('.')))),
  }))
}

const FileList: React.FC<{ files: FileEntry[] }> = ({ files }) => {
  return (
    <div className="whitespace-pre">
      {files.map((file, index) => (
        <div key={`${file.name}-${index}`} className="flex items-center gap-0.5">
          <ChatPathIcon path={file.name} kind={file.isDirectory ? 'folder' : 'file'} className="size-3.5" />
          <span>{file.name}</span>
        </div>
      ))}
    </div>
  )
}

export const CodexLsTool: React.FC<{ item: ToolItem; payload: any }> = ({ item, payload }) => {
  const { isGlobalStreaming, shimmerStyle } = useToolHostContext()
  const active = (item.status === 'started' || item.status === 'streaming') && isGlobalStreaming

  const args = payload?.args ?? {}
  const result = payload?.result?.success ?? {}
  const streamingOutput = payload?.streamingOutput ?? ''

  const command = result?.command ?? args?.command ?? ''
  const cwd = args?.cwd ?? ''

  // Completion can restore an early prefix omitted from output deltas.
  const rawOutput = active ? streamingOutput : (result?.stdout ?? streamingOutput)
  const output = filterSandboxNoise(rawOutput)
  // Codex reports the listed path with the command action; re-reading the
  // command would keep long flags, quotes and pipeline tails in the header.
  const reportedPath = typeof args?.path === 'string' ? args.path.trim() : ''
  const path = reportedPath || extractPathFromCommand(command, cwd)
  const directoryName = getDirectoryName(path)

  const classify = lsUsesClassifyFlag(stripShellWrapper(command))
  const files = parseLsOutput(output, classify)
  const totalFiles = files.length

  const inner = stripShellWrapper(command)
  const isPwd = /^\s*pwd\s*$/.test(inner)
  const isFind = /\bfind\b/.test(inner)

  const activeVerb = isPwd ? 'Getting' : isFind ? 'Finding' : 'Listing'
  const completedVerb = isPwd ? 'Got' : isFind ? 'Found' : 'Listed'

  if (isPwd) {
    return (
      <div className="flex items-center gap-1.5 text-xs whitespace-nowrap overflow-hidden text-neutral-600 dark:text-neutral-300">
        {active ? (
          <span style={shimmerStyle}>
            <span className="text-neutral-500 dark:text-neutral-400">{activeVerb}</span>
            <span className="text-neutral-400 dark:text-neutral-500"> working directory</span>
          </span>
        ) : (
          <>
            <span className="text-neutral-500 dark:text-neutral-400 shrink-0">{completedVerb}</span>
            <span className="text-neutral-400 dark:text-neutral-500 truncate">{output || directoryName}</span>
          </>
        )}
      </div>
    )
  }

  return (
    <ToolDisclosureView
      active={active}
      activeLabel={
        <>
          <span className="text-neutral-500 dark:text-neutral-400">{activeVerb}</span>
          <span className="text-neutral-400 dark:text-neutral-500"> {directoryName}</span>
        </>
      }
      summaryLabel={
        <>
          <span className="text-neutral-500 dark:text-neutral-400">{completedVerb}</span>
          <span className="text-neutral-400 dark:text-neutral-500">
            {totalFiles} {totalFiles === 1 ? 'file' : 'files'} in {directoryName}
          </span>
        </>
      }
      details={
        files.length > 0 ? (
          <FileList files={files} />
        ) : (
          <span className="text-neutral-400">(empty directory)</span>
        )
      }
      detailsClassName="mt-1.5 ml-4 max-h-64 overflow-auto text-xs text-neutral-800 dark:text-neutral-100"
      shimmerStyle={shimmerStyle}
    />
  )
}
