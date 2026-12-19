import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

import * as chatCoreModule from '@inspector/chat-core'
import type { PiRawEvent } from '@main/lib/pi/pi-event-normalizer'

const { countDiffLines } =
  (Reflect.get(chatCoreModule, 'default') ?? chatCoreModule) as typeof chatCoreModule

export const PI_WRITE_DIFF_MAX_INPUT_BYTES = 256 * 1024
export const PI_WRITE_DIFF_MAX_PATCH_CHARS = 180_000

export interface PiWriteStartSnapshot {
  callId: string
  path: string
  absolutePath: string
  beforeExists: boolean
  beforeContent: string
  afterContent: string
}

type PiWritePatchDetails = {
  path: string
  kind: 'add' | 'modify'
  patch: string
  diff: string
  linesAdded: number
  linesRemoved: number
  firstChangedLine: number
  newFile: boolean
}

function recordValue(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function writeToolName(raw: PiRawEvent): string {
  return stringValue(raw.toolName).trim().toLowerCase()
}

function isPiWriteTool(raw: PiRawEvent): boolean {
  const toolName = writeToolName(raw)
  if (!toolName) return false
  if (toolName.includes('todo') || toolName.includes('plan')) return false
  if (toolName === 'write' || toolName === 'create') return true
  return /(?:^|_)(write|create)(?:$|_)/.test(toolName)
}

function extractWritePath(args: Record<string, unknown>): string {
  return stringValue(
    args.path ??
      args.file_path ??
      args.filePath ??
      args.target_file ??
      args.targetFile,
  )
}

function normalizeRelativePath(value: string): string | null {
  const normalized = value.trim().replace(/\\/g, '/')
  if (!normalized || normalized === '.' || normalized === '..') return null
  const parts = normalized.split('/').filter(Boolean)
  if (parts.some((part) => part === '..')) return null
  return parts.join('/')
}

function resolveSafePath(rawPath: string, cwd: string): { relativePath: string; absolutePath: string } | null {
  const trimmedPath = rawPath.trim()
  const normalizedCwd = path.resolve(cwd)
  const absolutePath = path.isAbsolute(trimmedPath)
    ? path.resolve(trimmedPath)
    : path.resolve(normalizedCwd, trimmedPath)
  const relativeFromCwd = path.relative(normalizedCwd, absolutePath)
  if (!relativeFromCwd || relativeFromCwd === '..' || relativeFromCwd.startsWith(`..${path.sep}`) || path.isAbsolute(relativeFromCwd)) {
    return null
  }
  const relativePath = normalizeRelativePath(relativeFromCwd)
  if (!relativePath) return null
  return { relativePath, absolutePath }
}

function utf8ByteLength(value: string): number {
  return Buffer.byteLength(value, 'utf8')
}

function isPatchEligibleText(value: string): boolean {
  return utf8ByteLength(value) <= PI_WRITE_DIFF_MAX_INPUT_BYTES && !value.includes('\0')
}

function readBoundedExistingText(filePath: string): { exists: boolean; content: string } | null {
  let stats: ReturnType<typeof statSync>
  try {
    stats = statSync(filePath)
  } catch (error) {
    const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined
    return code === 'ENOENT' ? { exists: false, content: '' } : null
  }

  if (!stats.isFile()) return null
  if (stats.size > PI_WRITE_DIFF_MAX_INPUT_BYTES) return null

  let buffer: Buffer
  try {
    buffer = readFileSync(filePath)
  } catch {
    return null
  }
  if (buffer.length > PI_WRITE_DIFF_MAX_INPUT_BYTES || buffer.includes(0)) return null
  return { exists: true, content: buffer.toString('utf8') }
}

function patchPathLabel(filePath: string, prefix: 'a' | 'b'): string {
  return `${prefix}/${filePath.replace(/\t/g, ' ')}`
}

const NO_NEWLINE_AT_EOF_MARKER = '\\ No newline at end of file'

function hasTrailingNewline(content: string): boolean {
  return content.endsWith('\n')
}

function splitPatchContentLines(content: string): string[] {
  if (!content) return []
  return (hasTrailingNewline(content) ? content.slice(0, -1) : content).split('\n')
}

function rangeLabel(start: number, count: number): string {
  return `${Math.max(0, start)},${Math.max(0, count)}`
}

function appendChangedPatchLines(
  target: string[],
  lines: string[],
  start: number,
  end: number,
  content: string,
  prefix: '+' | '-',
): void {
  for (let index = start; index < end; index++) {
    target.push(`${prefix}${lines[index] ?? ''}`)
    if (index === lines.length - 1 && !hasTrailingNewline(content)) {
      target.push(NO_NEWLINE_AT_EOF_MARKER)
    }
  }
}

function createFinalNewlineOnlyHunk(
  beforeExists: boolean,
  beforeContent: string,
  afterContent: string,
  oldLines: string[],
  newLines: string[],
): string[] | null {
  if (!beforeExists || hasTrailingNewline(beforeContent) === hasTrailingNewline(afterContent)) return null
  if (oldLines.length === 0 || oldLines.length !== newLines.length) return null
  if (!oldLines.every((line, index) => line === newLines[index])) return null

  const changedIndex = oldLines.length - 1
  const contextStart = Math.max(0, changedIndex - 3)
  const contextBefore = oldLines.slice(contextStart, changedIndex)
  const hunkStart = contextStart + 1
  const hunkLineCount = contextBefore.length + 1
  const hunk = [
    `@@ -${rangeLabel(hunkStart, hunkLineCount)} +${rangeLabel(hunkStart, hunkLineCount)} @@`,
    ...contextBefore.map((line) => ` ${line}`),
  ]
  appendChangedPatchLines(hunk, oldLines, changedIndex, changedIndex + 1, beforeContent, '-')
  appendChangedPatchLines(hunk, newLines, changedIndex, changedIndex + 1, afterContent, '+')
  return hunk
}

function createUnifiedWritePatch(
  filePath: string,
  beforeExists: boolean,
  beforeContent: string,
  afterContent: string,
): string {
  const oldLines = splitPatchContentLines(beforeContent)
  const newLines = splitPatchContentLines(afterContent)

  let prefix = 0
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) {
    prefix += 1
  }

  let oldSuffixStart = oldLines.length
  let newSuffixStart = newLines.length
  while (
    oldSuffixStart > prefix &&
    newSuffixStart > prefix &&
    oldLines[oldSuffixStart - 1] === newLines[newSuffixStart - 1]
  ) {
    oldSuffixStart -= 1
    newSuffixStart -= 1
  }

  const contextStart = Math.max(0, prefix - 3)
  const contextBeforeCount = prefix - contextStart
  const removedCount = oldSuffixStart - prefix
  const addedCount = newSuffixStart - prefix
  const contextAfterCount = Math.min(3, oldLines.length - oldSuffixStart, newLines.length - newSuffixStart)
  const oldCount = contextBeforeCount + removedCount + contextAfterCount
  const newCount = contextBeforeCount + addedCount + contextAfterCount
  const oldStart = beforeExists && oldCount > 0 ? contextStart + 1 : 0
  const newStart = newCount > 0 ? contextStart + 1 : 0

  const header = [
    `diff --git ${patchPathLabel(filePath, 'a')} ${patchPathLabel(filePath, 'b')}`,
    ...(!beforeExists ? ['new file mode 100644'] : []),
    `--- ${beforeExists ? patchPathLabel(filePath, 'a') : '/dev/null'}`,
    `+++ ${patchPathLabel(filePath, 'b')}`,
  ]
  const hunk = createFinalNewlineOnlyHunk(beforeExists, beforeContent, afterContent, oldLines, newLines) ?? [
    `@@ -${rangeLabel(oldStart, oldCount)} +${rangeLabel(newStart, newCount)} @@`,
    ...oldLines.slice(contextStart, prefix).map((line) => ` ${line}`),
    ...oldLines.slice(prefix, oldSuffixStart).map((line) => `-${line}`),
    ...newLines.slice(prefix, newSuffixStart).map((line) => `+${line}`),
    ...oldLines.slice(oldSuffixStart, oldSuffixStart + contextAfterCount).map((line) => ` ${line}`),
  ]

  return [...header, ...hunk, ''].join('\n')
}

function summarizePatch(patch: string): { linesAdded: number; linesRemoved: number; firstChangedLine: number } {
  let firstChangedLine = 1
  for (const line of patch.split('\n')) {
    if (!line.startsWith('@@ ')) continue
    const match = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
    if (match && firstChangedLine === 1) {
      const parsed = Number.parseInt(match[1], 10)
      if (Number.isFinite(parsed)) firstChangedLine = Math.max(1, parsed)
    }
  }
  const { added, removed } = countDiffLines(patch)
  return { linesAdded: added, linesRemoved: removed, firstChangedLine }
}

function argsWithSnapshotPath(args: unknown, snapshotPath: string): Record<string, unknown> {
  const record = recordValue(args)
  if (!record) return { path: snapshotPath }
  return extractWritePath(record) ? record : { ...record, path: snapshotPath }
}

function createWritePatchDetails(snapshot: PiWriteStartSnapshot): PiWritePatchDetails | null {
  if (snapshot.beforeExists && snapshot.beforeContent === snapshot.afterContent) return null
  const patch = createUnifiedWritePatch(
    snapshot.path,
    snapshot.beforeExists,
    snapshot.beforeContent,
    snapshot.afterContent,
  )
  if (!patch.includes('\n@@ ')) return null
  if (patch.length > PI_WRITE_DIFF_MAX_PATCH_CHARS) return null
  const summary = summarizePatch(patch)
  return {
    path: snapshot.path,
    kind: snapshot.beforeExists ? 'modify' : 'add',
    patch,
    diff: patch,
    linesAdded: summary.linesAdded,
    linesRemoved: summary.linesRemoved,
    firstChangedLine: summary.firstChangedLine,
    newFile: !snapshot.beforeExists,
  }
}

export function capturePiWriteStart(raw: PiRawEvent, cwd: string): PiWriteStartSnapshot | null {
  if (raw.type !== 'tool_execution_start' || !isPiWriteTool(raw)) return null
  const callId = stringValue(raw.toolCallId)
  if (!callId) return null
  const args = recordValue(raw.args)
  if (!args) return null
  const rawPath = extractWritePath(args)
  const afterContent = typeof args.content === 'string' ? args.content : undefined
  if (!rawPath || afterContent === undefined || !isPatchEligibleText(afterContent)) return null
  const resolvedPath = resolveSafePath(rawPath, cwd)
  if (!resolvedPath) return null
  const before = existsSync(resolvedPath.absolutePath)
    ? readBoundedExistingText(resolvedPath.absolutePath)
    : { exists: false, content: '' }
  if (!before || !isPatchEligibleText(before.content)) return null
  return {
    callId,
    path: resolvedPath.relativePath,
    absolutePath: resolvedPath.absolutePath,
    beforeExists: before.exists,
    beforeContent: before.content,
    afterContent,
  }
}

export function enrichPiWriteEndWithPatch(raw: PiRawEvent, snapshot: PiWriteStartSnapshot | undefined): PiRawEvent {
  if (raw.type !== 'tool_execution_end' || !snapshot || raw.isError === true) return raw
  const details = createWritePatchDetails(snapshot)
  if (!details) return raw

  const result = recordValue(raw.result)
  const success = recordValue(result?.success)
  const resultDetails = recordValue(success?.details)

  if (result) {
    return {
      ...raw,
      args: argsWithSnapshotPath(raw.args, snapshot.path),
      result: {
        ...result,
        success: success
          ? {
              ...success,
              path: success.path ?? snapshot.path,
              details: {
                ...resultDetails,
                ...details,
              },
            }
          : {
              path: snapshot.path,
              details,
            },
      },
    }
  }

  return {
    ...raw,
    args: argsWithSnapshotPath(raw.args, snapshot.path),
    result: {
      success: {
        path: snapshot.path,
        details,
      },
    },
  }
}

export function trackPiWriteDiffForEvent(
  raw: PiRawEvent,
  cwd: string,
  snapshotsByCallId: Map<string, PiWriteStartSnapshot>,
): PiRawEvent {
  if (raw.type === 'tool_execution_start') {
    const snapshot = capturePiWriteStart(raw, cwd)
    if (snapshot) snapshotsByCallId.set(snapshot.callId, snapshot)
    return raw
  }

  if (raw.type !== 'tool_execution_end') return raw

  const callId = stringValue(raw.toolCallId)
  const snapshot = callId ? snapshotsByCallId.get(callId) : undefined
  if (callId) snapshotsByCallId.delete(callId)
  return enrichPiWriteEndWithPatch(raw, snapshot)
}
