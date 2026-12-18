import type { AgentToolCallEvent } from './types'
import { normalizePatchPath } from './canonical-radius-events'

export type FilePatchPayload = {
  args?: unknown
  projectPath?: string
  result?: unknown
  streamingOutput?: string
}

function recordValue(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function fileResultPath(file: Record<string, unknown>): string | null {
  return typeof file.path === 'string' && file.path.trim() ? file.path : null
}

function snapshotPaths(event: AgentToolCallEvent): Set<string> | null {
  const rawPayload = recordValue(recordValue(event.raw)?.payload)
  if (!Array.isArray(rawPayload?.snapshotPaths)) return null
  return new Set(rawPayload.snapshotPaths.map(normalizePatchPath).filter(Boolean))
}

function snapshotFiles(success: Record<string, unknown>): Record<string, unknown>[] {
  return Array.isArray(success.files)
    ? success.files.map(recordValue).filter((file): file is Record<string, unknown> => Boolean(file))
    : []
}

function mergeSnapshotFiles(
  existingFiles: Record<string, unknown>[],
  incomingFiles: Record<string, unknown>[],
  retainedPaths: Set<string> | null,
): Record<string, unknown>[] {
  const filesByPath = new Map<string, Record<string, unknown>>()

  for (const file of existingFiles) {
    const path = fileResultPath(file)
    if (path && (!retainedPaths || retainedPaths.has(path))) filesByPath.set(path, file)
  }
  for (const file of incomingFiles) {
    const path = fileResultPath(file)
    if (path) filesByPath.set(path, file)
  }

  return Array.from(filesByPath.values())
}

function totalLines(files: Record<string, unknown>[], key: 'linesAdded' | 'linesRemoved'): number {
  return files.reduce(
    (total, file) => total + (typeof file[key] === 'number' ? file[key] : 0),
    0,
  )
}

export function applyItemDelta(
  existingPayload: FilePatchPayload,
  event: AgentToolCallEvent,
): FilePatchPayload {
  const existingSuccess = recordValue(recordValue(existingPayload.result)?.success) ?? {}
  const incomingSuccess = recordValue(recordValue(event.result)?.success) ?? {}
  const files = mergeSnapshotFiles(
    snapshotFiles(existingSuccess),
    snapshotFiles(incomingSuccess),
    snapshotPaths(event),
  )
  const path = files.length === 1 ? fileResultPath(files[0]) ?? 'file' : `${files.length} files`
  return {
    args: {
      ...(recordValue(existingPayload.args) ?? {}),
      ...(recordValue(event.args) ?? {}),
      path,
    },
    ...(event.projectPath || existingPayload.projectPath
      ? { projectPath: event.projectPath ?? existingPayload.projectPath }
      : {}),
    result: {
      success: {
        path,
        files,
        linesAdded: totalLines(files, 'linesAdded'),
        linesRemoved: totalLines(files, 'linesRemoved'),
        snapshotScope: 'item',
      },
    },
    streamingOutput: undefined,
  }
}
