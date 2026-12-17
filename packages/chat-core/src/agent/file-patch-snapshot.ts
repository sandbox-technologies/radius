import type { AgentToolCallEvent } from './types'
import type { ToolItem } from './output-types'
import { normalizePatchPath } from './canonical-radius-events'

export type FilePatchPayload = {
  args?: unknown
  projectPath?: string
  result?: unknown
  streamingOutput?: string
  turnFileSnapshot?: Omit<FilePatchPayload, 'turnFileSnapshot'>
}

type SnapshotScope = 'item' | 'turn'

function recordValue(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function fileResultPath(file: Record<string, unknown>): string | null {
  return typeof file.path === 'string' && file.path.trim() ? file.path : null
}

function snapshotScope(value: unknown): SnapshotScope | undefined {
  return value === 'turn' || value === 'item' ? value : undefined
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

function mergeSnapshotPayload(
  existingPayload: FilePatchPayload,
  event: AgentToolCallEvent,
): FilePatchPayload {
  const existingSuccess = recordValue(recordValue(existingPayload.result)?.success) ?? {}
  const incomingSuccess = recordValue(recordValue(event.result)?.success) ?? {}
  const existingScope = snapshotScope(existingSuccess.snapshotScope)
  const incomingScope = snapshotScope(incomingSuccess.snapshotScope)

  const files = mergeSnapshotFiles(
    snapshotFiles(existingSuccess),
    snapshotFiles(incomingSuccess),
    snapshotPaths(event),
  )
  const path = files.length === 1 ? fileResultPath(files[0]) ?? 'file' : `${files.length} files`
  // Keep patch text exclusively on its file. A snapshot is a replacement,
  // never a stdout delta. In particular, clearing it must not keep the last diff.
  const { patch: _patch, diff: _diff, ...singleFile } = files.length === 1 ? files[0] : {}
  const scope = incomingScope ?? existingScope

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
        ...singleFile,
        path,
        files,
        linesAdded: totalLines(files, 'linesAdded'),
        linesRemoved: totalLines(files, 'linesRemoved'),
        newFile: files.length > 0 && files.every((file) => file.newFile === true),
        ...(scope ? { snapshotScope: scope } : {}),
      },
    },
    streamingOutput: undefined,
  }
}

export type TurnFileSnapshot = NonNullable<FilePatchPayload['turnFileSnapshot']>

/** Whether the event is one file of a turn-wide snapshot. */
export function isTurnFilePatchEvent(event: AgentToolCallEvent): boolean {
  return recordValue(recordValue(event.result)?.success)?.snapshotScope === 'turn'
}

/**
 * @param turnSnapshot The turn's snapshot as of the previous turn-scoped
 *   event, whichever tool that event was addressed to. A turn's snapshot is
 *   one thing; providers address its events to the edit tool that is active
 *   and send only the files that changed, so a later tool continues from what
 *   earlier tools were told, not from nothing.
 */
export function mergeFilePatchSnapshot(
  existingPayload: FilePatchPayload,
  event: AgentToolCallEvent,
  turnSnapshot?: TurnFileSnapshot,
): FilePatchPayload {
  const existingSuccess = recordValue(recordValue(existingPayload.result)?.success)
  const incomingSuccess = recordValue(recordValue(event.result)?.success)

  if (incomingSuccess?.snapshotScope === 'turn') {
    const turnFileSnapshot = mergeSnapshotPayload(turnSnapshot ?? existingPayload.turnFileSnapshot ?? {}, event)
    return {
      ...existingPayload,
      ...(!existingSuccess || existingSuccess.snapshotScope === 'turn' ? turnFileSnapshot : {}),
      turnFileSnapshot,
    }
  }

  return {
    ...existingPayload,
    ...mergeSnapshotPayload(existingSuccess?.snapshotScope === 'turn' ? {} : existingPayload, event),
  }
}

export function withTurnFilePatchSnapshot(item: ToolItem): ToolItem {
  const payload = recordValue(item.payload)
  const turnFileSnapshot = recordValue(payload?.turnFileSnapshot)
  return turnFileSnapshot ? { ...item, payload: { ...payload, ...turnFileSnapshot } } : item
}
