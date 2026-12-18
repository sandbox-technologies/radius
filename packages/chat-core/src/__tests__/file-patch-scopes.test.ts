import { summarizeFileChanges } from './file-change-totals'
import { describe, expect, it } from 'vitest'

import { createCanonicalRadiusAgentEvent, RadiusAgentEventReducer, withTurnFilePatchSnapshot } from '../index'
import type { AgentEventItem, ToolItem } from '../agent/output-types'
import type { CanonicalRadiusAgentEvent } from '../agent/canonical-radius-events'

function toolsFromItems(items: AgentEventItem[]): ToolItem[] {
  return items.flatMap((item): ToolItem[] => {
    if (item.kind === 'tool') return [item]
    if (item.kind === 'explore' || item.kind === 'interleaved-explore') return toolsFromItems(item.items)
    if (item.kind === 'thinking' && item.children) return toolsFromItems(item.children)
    return []
  })
}

function event(seq: number, kind: CanonicalRadiusAgentEvent['kind'], payload: Record<string, unknown> = {}) {
  return createCanonicalRadiusAgentEvent({
    conversationId: 'conversation-1', turnId: 'turn-1', runId: 'run-1',
    seq, kind, payload, source: 'codex-bridge', createdAt: seq,
  })
}

describe('item and turn file patch scopes', () => {
  it('retains five individual creations while the turn summary rolls up to five files', () => {
    const reducer = new RadiusAgentEventReducer()
    const events = [event(1, 'turn.started', { transcript: { interleavedTools: 'all' } })]
    const files = Array.from({ length: 5 }, (_, index) => ({
      path: `line-${index + 1}.txt`, kind: 'add', linesAdded: 1, linesRemoved: 0,
      patch: `@@ -0,0 +1 @@\n+This is line ${index + 1}.\n`,
    }))

    for (const [index, file] of files.entries()) {
      const toolId = `edit-${index + 1}`
      events.push(event(events.length + 1, 'tool.started', {
        toolId, toolName: 'CodexApplyPatch', args: { path: `/workspace/${file.path}` },
        tool: { kind: 'edit', protocol: 'native', isExploreLike: false },
      }))
      events.push(event(events.length + 1, 'tool.completed', {
        toolId, toolName: 'CodexApplyPatch',
        result: { success: { ...file, path: `/workspace/${file.path}`, newFile: true } },
      }))
      events.push(event(events.length + 1, 'file.patch.updated', {
        toolId, snapshotScope: 'item', snapshotPaths: [`/workspace/${file.path}`],
        file: { ...file, path: `/workspace/${file.path}` },
      }))
      for (const snapshotFile of files.slice(0, index + 1)) {
        events.push(event(events.length + 1, 'file.patch.updated', {
          toolId, snapshotScope: 'turn', snapshotPaths: files.slice(0, index + 1).map((entry) => entry.path),
          file: snapshotFile,
        }))
      }

      const state = reducer.apply(events.slice(reducer.getState().lastSeq), { isStreaming: true })
      expect(summarizeFileChanges(state.fileChanges)).toEqual({ filesChanged: index + 1, linesAdded: index + 1, linesRemoved: 0 })
      const tools = toolsFromItems(state.agentItems)
      expect(tools).toHaveLength(index + 1)
      for (const [toolIndex, tool] of tools.entries()) {
        expect(tool.payload).toMatchObject({
          result: { success: {
            path: `workspace/${files[toolIndex].path}`, linesAdded: 1, linesRemoved: 0, snapshotScope: 'item',
          } },
        })
        expect((tool.payload as { result: { success: { files: unknown[] } } }).result.success.files).toHaveLength(1)
      }
      // An edit and its cumulative summary are distinct. Neither should
      // repeat its own file text in stdout or in the enclosing result.
      for (const tool of [tools[index], withTurnFilePatchSnapshot(tools[index])]) {
        expect(tool.payload).not.toHaveProperty('result.success.patch')
        expect(tool.payload).not.toHaveProperty('streamingOutput', file.patch)
      }
      expect(withTurnFilePatchSnapshot(tools[index]).payload).toMatchObject({
        result: { success: { files: files.slice(0, index + 1), linesAdded: index + 1, linesRemoved: 0 } },
      })
    }

    events.push(event(events.length + 1, 'turn.completed', { exitCode: 0 }))
    const completed = reducer.apply(events.slice(reducer.getState().lastSeq), { isStreaming: false })
    const replayed = new RadiusAgentEventReducer().apply(events, { isStreaming: false })
    expect(replayed.agentItems).toEqual(completed.agentItems)
    expect(summarizeFileChanges(replayed.fileChanges)).toEqual({ filesChanged: 5, linesAdded: 5, linesRemoved: 0 })
  })

  it('rolls the turn summary up when each turn update carries only the file that changed', () => {
    // What the Codex bridge sends: a turn snapshot event names every path in
    // the snapshot but carries one changed file, addressed to whichever edit
    // tool is active. Each tool must still see the whole turn so far.
    const reducer = new RadiusAgentEventReducer()
    const events = [event(1, 'turn.started', { transcript: { interleavedTools: 'all' } })]
    const files = Array.from({ length: 5 }, (_, index) => ({
      path: `line-${index + 1}.txt`, kind: 'add', linesAdded: 1, linesRemoved: 0,
      patch: `@@ -0,0 +1 @@\n+This is line ${index + 1}.\n`,
    }))

    for (const [index, file] of files.entries()) {
      const toolId = `edit-${index + 1}`
      events.push(event(events.length + 1, 'tool.started', {
        toolId, toolName: 'CodexApplyPatch', args: { path: `/workspace/${file.path}` },
        tool: { kind: 'edit', protocol: 'native', isExploreLike: false },
      }))
      events.push(event(events.length + 1, 'file.patch.updated', {
        toolId, snapshotScope: 'item', snapshotPaths: [`/workspace/${file.path}`],
        file: { ...file, path: `/workspace/${file.path}` },
      }))
      events.push(event(events.length + 1, 'file.patch.updated', {
        toolId, snapshotScope: 'turn', snapshotPaths: files.slice(0, index + 1).map((entry) => entry.path),
        file,
      }))

      const state = reducer.apply(events.slice(reducer.getState().lastSeq), { isStreaming: true })
      expect(summarizeFileChanges(state.fileChanges)).toEqual({ filesChanged: index + 1, linesAdded: index + 1, linesRemoved: 0 })
      const tools = toolsFromItems(state.agentItems)
      expect(withTurnFilePatchSnapshot(tools[index]).payload).toMatchObject({
        result: { success: { files: files.slice(0, index + 1), linesAdded: index + 1, linesRemoved: 0, snapshotScope: 'turn' } },
      })
      // Earlier tools keep the turn as it was when they were the active one.
      if (index > 0) {
        expect((withTurnFilePatchSnapshot(tools[0]).payload as { result: { success: { files: unknown[] } } })
          .result.success.files).toHaveLength(1)
      }
    }

    // The first file leaves the turn's diff; the event carries another file.
    events.push(event(events.length + 1, 'file.patch.updated', {
      toolId: 'edit-5', snapshotScope: 'turn', snapshotPaths: files.slice(1).map((entry) => entry.path), file: files[1],
    }))
    events.push(event(events.length + 1, 'turn.completed', { exitCode: 0 }))
    const completed = reducer.apply(events.slice(reducer.getState().lastSeq), { isStreaming: false })
    expect(summarizeFileChanges(completed.fileChanges)).toEqual({ filesChanged: 4, linesAdded: 4, linesRemoved: 0 })
    expect(withTurnFilePatchSnapshot(toolsFromItems(completed.agentItems)[4]).payload).toMatchObject({
      result: { success: { files: files.slice(1), linesAdded: 4 } },
    })
    const replayed = new RadiusAgentEventReducer().apply(events, { isStreaming: false })
    expect(replayed.agentItems).toEqual(completed.agentItems)
  })

  it.each(['', '/workspace/'])('keeps a genuinely multi-file call intact with path prefix %s', (prefix) => {
    const reducer = new RadiusAgentEventReducer()
    const files = ['first.ts', 'second.ts'].map((path) => ({ path, kind: 'modify', linesAdded: 2, linesRemoved: 1 }))
    const state = reducer.apply([
      event(1, 'turn.started'),
      ...files.map((file, index) => event(index + 2, 'file.patch.updated', {
        toolId: 'multi-edit', snapshotScope: 'item', snapshotPaths: files.map((entry) => `${prefix}${entry.path}`),
        file: { ...file, path: `${prefix}${file.path}` },
      })),
      ...[...files, { path: 'earlier.ts', kind: 'add', linesAdded: 10, linesRemoved: 0 }].map((file, index) => (
        event(index + 4, 'file.patch.updated', {
          toolId: 'multi-edit', snapshotScope: 'turn', snapshotPaths: ['first.ts', 'second.ts', 'earlier.ts'], file,
        })
      )),
    ], { isStreaming: true })

    expect(toolsFromItems(state.agentItems)[0].payload).toMatchObject({
      result: { success: {
        path: '2 files', linesAdded: 4, linesRemoved: 2,
        files: files.map((file) => ({ ...file, path: `${prefix.replace(/^\//, '')}${file.path}` })),
      } },
    })
    expect(summarizeFileChanges(state.fileChanges)).toEqual({ filesChanged: 3, linesAdded: 14, linesRemoved: 2 })
  })

  it('replaces a turn-only fallback with item details while retaining the rolling snapshot', () => {
    const reducer = new RadiusAgentEventReducer()
    const earlier = { path: 'earlier.ts', kind: 'add', linesAdded: 1, linesRemoved: 0 }
    const changed = { path: 'app.ts', kind: 'modify', linesAdded: 6, linesRemoved: 4 }
    const state = reducer.apply([
      event(1, 'turn.started'),
      event(2, 'file.patch.updated', {
        toolId: 'edit-2', snapshotScope: 'turn', snapshotPaths: ['earlier.ts', 'app.ts'], file: earlier,
      }),
      event(3, 'file.patch.updated', {
        toolId: 'edit-2', snapshotScope: 'turn', snapshotPaths: ['earlier.ts', 'app.ts'], file: changed,
      }),
      event(4, 'file.patch.updated', {
        toolId: 'edit-2', snapshotScope: 'item', snapshotPaths: ['app.ts'],
        file: { ...changed, linesAdded: 2, linesRemoved: 1 },
      }),
    ], { isStreaming: true })
    const tool = toolsFromItems(state.agentItems)[0]
    expect(tool.payload).toMatchObject({
      result: { success: { path: 'app.ts', files: [{ path: 'app.ts' }], linesAdded: 2, linesRemoved: 1 } },
    })
    expect(withTurnFilePatchSnapshot(tool).payload).toMatchObject({
      result: { success: { files: [earlier, changed], linesAdded: 7, linesRemoved: 4 } },
    })
    expect(summarizeFileChanges(state.fileChanges)).toEqual({ filesChanged: 2, linesAdded: 7, linesRemoved: 4 })
  })

  it('keeps successive edits to one file separate without adding the cumulative line totals twice', () => {
    const reducer = new RadiusAgentEventReducer()
    const file = { path: 'app.ts', kind: 'modify', linesAdded: 2, linesRemoved: 1 }
    const state = reducer.apply([
      event(1, 'turn.started'),
      event(2, 'file.patch.updated', { toolId: 'edit-1', snapshotScope: 'item', snapshotPaths: ['app.ts'], file }),
      event(3, 'file.patch.updated', { toolId: 'edit-1', snapshotScope: 'turn', snapshotPaths: ['app.ts'], file }),
      event(4, 'file.patch.updated', {
        toolId: 'edit-2', snapshotScope: 'item', snapshotPaths: ['app.ts'],
        file: { ...file, linesAdded: 3, linesRemoved: 2 },
      }),
      event(5, 'file.patch.updated', {
        toolId: 'edit-2', snapshotScope: 'turn', snapshotPaths: ['app.ts'],
        file: { ...file, linesAdded: 4, linesRemoved: 1 },
      }),
    ], { isStreaming: true })
    const tools = toolsFromItems(state.agentItems)
    expect(tools.map((tool) => tool.payload)).toMatchObject([
      { result: { success: { linesAdded: 2, linesRemoved: 1 } } },
      { result: { success: { linesAdded: 3, linesRemoved: 2 } } },
    ])
    expect(withTurnFilePatchSnapshot(tools[1]).payload).toMatchObject({
      result: { success: { linesAdded: 4, linesRemoved: 1 } },
    })
    expect(summarizeFileChanges(state.fileChanges)).toEqual({ filesChanged: 1, linesAdded: 4, linesRemoved: 1 })

    const cancelled = reducer.apply([
      { ...event(6, 'tool.completed', { toolId: 'edit-2', toolName: 'CodexApplyPatch' }), status: 'cancelled' },
    ], { isStreaming: true })
    const cancelledTool = toolsFromItems(cancelled.agentItems)[1]
    expect(cancelledTool.status).toBe('cancelled')
    expect(withTurnFilePatchSnapshot(cancelledTool).payload).toMatchObject({
      result: { success: { linesAdded: 4, linesRemoved: 1 } },
    })
  })
})
