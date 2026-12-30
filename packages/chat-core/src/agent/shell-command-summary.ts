import {
  parseShellCommand,
  parseShellInvocation,
  shellCommandKindOf,
  shellWrapperScript,
  type ShellCommandKind,
  type ShellInvocation,
} from './shell-command-rules'
import { shellSearchQuery } from './shell-search-query'
import { truncateLabel } from './truncate-label'
import { tokenizeShell } from './shell-tokenizer'

export type { ShellCommandKind } from './shell-command-rules'

export type ShellLineRange = { start?: number; end?: number }
export type ShellRead = { file: string; lineRange?: ShellLineRange }

const GENERIC_TOOL_LABELS = new Set([
  'running command',
  'ran command',
  'command',
  'running tool',
  'tool',
  'reading',
  'read',
  'searching',
  'searched',
  'listing',
  'listed',
])

export function shellArgCommand(args?: Record<string, unknown>): string {
  return typeof args?.command === 'string'
    ? args.command
    : typeof args?.cmd === 'string'
      ? args.cmd
      : ''
}

export function shellArgPath(args?: Record<string, unknown>): string | undefined {
  for (const key of ['path', 'file', 'filename', 'file_path', 'filePath', 'target_file']) {
    const value = args?.[key]
    if (typeof value === 'string') return value
  }
  return undefined
}

export function basenameFromPath(value: string): string {
  return value.split('/').filter(Boolean).pop() || value
}

/** the script inside `bash -lc '...'` when the whole line is such a wrapper, else the line itself */
export function stripShellWrapper(command: string): string {
  const segments = tokenizeShell(command)
  const invocation = segments?.length === 1 ? parseShellInvocation(segments[0]) : undefined
  const script = invocation && shellWrapperScript(invocation)
  return script === undefined ? command.trim() : stripShellWrapper(script)
}

export function meaningfulToolLabel(label: string): string {
  const cleaned = label.trim()
  if (!cleaned || GENERIC_TOOL_LABELS.has(cleaned.toLowerCase())) return ''
  return cleaned
}

export function stripToolLabelPrefix(label: string, pattern: RegExp): string {
  return meaningfulToolLabel(label.replace(pattern, '').trim())
}

function isSed(invocation: ShellInvocation): boolean {
  return invocation.name === 'sed'
}

function optionValue(invocation: ShellInvocation, names: readonly string[]): string | undefined {
  return invocation.options.find((option) => names.includes(option.option))?.value?.value
}

function readTarget(invocation: ShellInvocation): string {
  if (invocation.rule.kind !== 'read') return ''
  const operand = invocation.operands[0]
  // a lone `-` means stdin, so there is no file to show
  if (operand) return operand.value === '-' ? '' : operand.value
  return invocation.redirects.find((redirect) => redirect.operator === '<')?.target?.value ?? ''
}

function lineRange(invocation: ShellInvocation): ShellLineRange | undefined {
  const count = optionValue(invocation, ['-n', '--lines'])
  const lines = count && /^\d+$/.test(count) ? Number(count) : undefined
  if (invocation.name === 'head') return lines ? { start: 1, end: lines } : undefined
  if (invocation.name === 'tail') return lines ? { end: lines } : undefined
  if (invocation.name !== 'sed' || !invocation.options.some((option) => option.option === '-n')) return undefined
  const range = /^(\d+),(\d+)p$/.exec(invocation.script?.value ?? '')
  return range ? { start: Number(range[1]), end: Number(range[2]) } : undefined
}

function findRead(invocations: ShellInvocation[]): ShellRead | undefined {
  for (const invocation of invocations) {
    const file = readTarget(invocation)
    // in `nl -ba file | sed -n '1,40p'` the lines come from the sed after the pipe
    if (file) return { file, lineRange: lineRange(invocation) ?? invocations.map(lineRange).find(Boolean) }
  }
  return undefined
}

function summarizeRunningCommand(command: string): string {
  const inner = stripShellWrapper(command)
  const truncated = truncateLabel(inner, 72, '...')
  return `Running ${truncated || 'command'}`
}

export function isShellSedCommand(command: string): boolean {
  return parseShellCommand(command)?.some(isSed) ?? false
}

export function shellCommandKind(command: string): ShellCommandKind {
  const invocations = parseShellCommand(command)
  // sed line picks stay in the command lane, even after `nl -ba file |`
  if (!invocations || invocations.some(isSed)) return 'command'
  return shellCommandKindOf(invocations[0])
}

/** the file a read command shows and the lines it picks. unlike the row summary, sed counts here. */
export function readFromShellCommand(command: string): ShellRead | undefined {
  const invocations = parseShellCommand(command)
  return invocations ? findRead(invocations) : undefined
}

export function fileFromShellReadCommand(command: string): string {
  const invocations = parseShellCommand(command)
  if (!invocations || invocations.some(isSed)) return ''
  return findRead(invocations)?.file ?? ''
}

export function searchQueryFromShellCommand(command: string): string {
  return shellSearchQuery(command)?.value ?? ''
}

export function summarizeShellCommand(command: string): string {
  const invocations = parseShellCommand(command)
  if (!invocations || invocations.some(isSed)) return summarizeRunningCommand(command)

  const read = findRead(invocations)
  if (read) return `Reading ${basenameFromPath(read.file)}`

  const kind = shellCommandKindOf(invocations[0])
  if (kind === 'ls') return 'Listing files'

  const search = shellSearchQuery(command)
  if (search?.quoted) {
    const query = search.value
    return `Searching for ${truncateLabel(query, 32, '...')}`
  }
  if (kind === 'search') return 'Searching files'

  return summarizeRunningCommand(command)
}
