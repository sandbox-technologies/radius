import path from 'node:path'
import type { AgentEventItem, AgentRunEntry, FileDelta } from '@inspector/chat-core'

import * as canonicalModule from '@inspector/chat-core/agent/canonical-radius-events'

const { filePatchesFromToolCompletion } = (Reflect.get(canonicalModule, 'default') ?? canonicalModule) as typeof canonicalModule

export function childFileChanges(changes: readonly FileDelta[], cwd?: string): Pick<AgentRunEntry, 'fileDeltas'> {
  const fileDeltas = changes.flatMap(file => {
    if (!file.path || file.path.includes('\0') || (!path.isAbsolute(file.path) && !cwd)) return []
    return [{ path: path.resolve(cwd ?? '/', file.path), linesAdded: file.linesAdded, linesRemoved: file.linesRemoved, kind: file.kind, patch: file.patch }]
  })
  return { fileDeltas }
}

// Older child captures kept the tool receipts in the transcript only. Recover
// paths that those receipts identify without inferring a historical cwd.
export function capturedChildFiles(run: AgentRunEntry): FileDelta[] {
  if (run.fileDeltas) return run.fileDeltas
  const changes: FileDelta[] = []
  function visit(item: AgentEventItem) {
    if (item.kind === 'thinking') return item.children?.forEach(visit)
    if (item.kind === 'explore') return item.items.forEach(visit)
    if (item.kind === 'interleaved-explore') return item.items.forEach(child => { if (child.kind === 'tool') visit(child) })
    if (item.kind !== 'tool' || item.status !== 'completed') return
    const payload = item.payload as { args?: Record<string, unknown>; result?: { success?: unknown }; projectPath?: string } | undefined
    if (!payload?.result?.success) return
    const patches = filePatchesFromToolCompletion({
      toolName: item.toolName ?? '', toolLabel: item.label, toolKind: item.tool?.kind, args: payload.args, result: payload.result,
    })
    for (const file of patches) {
      const argument = patches.length === 1 ? payload.args?.file_path ?? payload.args?.path : undefined
      const source = file.sourcePath ?? (typeof argument === 'string' && path.isAbsolute(argument) ? argument : file.path)
      if (!path.isAbsolute(source) && !payload.projectPath) continue
      changes.push({ path: path.resolve(payload.projectPath ?? '/', source), linesAdded: file.linesAdded ?? 0,
        linesRemoved: file.linesRemoved ?? 0, patch: file.patch, kind: file.kind })
    }
  }
  run.items.forEach(visit)
  return changes
}
