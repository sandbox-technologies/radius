/**
 * EditBaselineStore Unit Tests
 * 
 * Tests for the stack-based undo/keep baseline management system.
 * Covers all edge cases for:
 * - Recording edits
 * - Setting/clearing baselines
 * - Marking edits as handled
 * - Detecting agent-created files
 * - Aggregating changes
 */

import { describe, it, expect, beforeEach } from 'vitest'
import { EditBaselineStore } from '../EditBaselineStore'

describe('EditBaselineStore', () => {
  const chatKey = 'test-chat-123'

  beforeEach(() => {
    // Reset state before each test
    EditBaselineStore.resetChat(chatKey)
  })

  describe('recordEdit', () => {
    it('should record a new edit', () => {
      EditBaselineStore.recordEdit(chatKey, {
        callId: 'call-1',
        path: 'src/App.tsx',
        beforeContent: 'const App = () => {}',
        afterContent: 'const App = () => { return <div /> }',
        isNewFile: false,
        runId: 'run-1',
      })

      const edits = EditBaselineStore.getPendingEdits(chatKey)
      expect(edits).toHaveLength(1)
      expect(edits[0].callId).toBe('call-1')
      expect(edits[0].path).toBe('src/App.tsx')
    })

    it('should update existing edit with same callId', () => {
      EditBaselineStore.recordEdit(chatKey, {
        callId: 'call-1',
        path: 'src/App.tsx',
        beforeContent: 'original',
        afterContent: 'first change',
        isNewFile: false,
      })

      EditBaselineStore.recordEdit(chatKey, {
        callId: 'call-1',
        path: 'src/App.tsx',
        beforeContent: 'original',
        afterContent: 'updated change',
        isNewFile: false,
      })

      const edits = EditBaselineStore.getPendingEdits(chatKey)
      expect(edits).toHaveLength(1)
      expect(edits[0].afterContent).toBe('updated change')
    })

    it('should not record already handled edits', () => {
      EditBaselineStore.recordEdit(chatKey, {
        callId: 'call-1',
        path: 'src/App.tsx',
        beforeContent: 'A',
        afterContent: 'B',
        isNewFile: false,
      })

      EditBaselineStore.markCallIdsHandled(chatKey, ['call-1'])

      // Try to record same callId again
      EditBaselineStore.recordEdit(chatKey, {
        callId: 'call-1',
        path: 'src/App.tsx',
        beforeContent: 'A',
        afterContent: 'C',
        isNewFile: false,
      })

      const edits = EditBaselineStore.getPendingEdits(chatKey)
      expect(edits).toHaveLength(0)
    })

    it('should record multiple edits to same file', () => {
      EditBaselineStore.recordEdit(chatKey, {
        callId: 'call-1',
        path: 'src/App.tsx',
        beforeContent: 'A',
        afterContent: 'B',
        isNewFile: false,
      })

      EditBaselineStore.recordEdit(chatKey, {
        callId: 'call-2',
        path: 'src/App.tsx',
        beforeContent: 'B',
        afterContent: 'C',
        isNewFile: false,
      })

      const edits = EditBaselineStore.getPendingEdits(chatKey)
      expect(edits).toHaveLength(2)
    })

    it('should record edits to different files', () => {
      EditBaselineStore.recordEdit(chatKey, {
        callId: 'call-1',
        path: 'src/App.tsx',
        beforeContent: 'A',
        afterContent: 'B',
        isNewFile: false,
      })

      EditBaselineStore.recordEdit(chatKey, {
        callId: 'call-2',
        path: 'src/utils.ts',
        beforeContent: 'X',
        afterContent: 'Y',
        isNewFile: false,
      })

      const editsByFile = EditBaselineStore.getPendingEditsByFile(chatKey)
      expect(editsByFile.size).toBe(2)
      expect(editsByFile.get('src/App.tsx')).toHaveLength(1)
      expect(editsByFile.get('src/utils.ts')).toHaveLength(1)
    })
  })

  describe('baseline management', () => {
    it('should start with no baseline', () => {
      const baseline = EditBaselineStore.getBaseline(chatKey)
      expect(baseline).toBeUndefined()
    })

    it('should set baseline for files', () => {
      const fileContents = new Map<string, string>([
        ['src/App.tsx', 'const App = () => <div>Hello</div>'],
        ['src/utils.ts', 'export const util = () => {}'],
      ])

      EditBaselineStore.setBaseline(chatKey, fileContents)

      const baseline = EditBaselineStore.getBaseline(chatKey)
      expect(baseline).toBeDefined()
      expect(baseline?.get('src/App.tsx')).toBe('const App = () => <div>Hello</div>')
      expect(baseline?.get('src/utils.ts')).toBe('export const util = () => {}')
    })

    it('should get baseline for specific file', () => {
      const fileContents = new Map<string, string>([
        ['src/App.tsx', 'content A'],
      ])
      EditBaselineStore.setBaseline(chatKey, fileContents)

      const content = EditBaselineStore.getBaselineForFile(chatKey, 'src/App.tsx')
      expect(content).toBe('content A')

      const missing = EditBaselineStore.getBaselineForFile(chatKey, 'src/Missing.tsx')
      expect(missing).toBeUndefined()
    })

    it('should update baseline when set again', () => {
      EditBaselineStore.setBaseline(chatKey, new Map([['src/App.tsx', 'version 1']]))
      EditBaselineStore.setBaseline(chatKey, new Map([['src/App.tsx', 'version 2']]))

      const content = EditBaselineStore.getBaselineForFile(chatKey, 'src/App.tsx')
      expect(content).toBe('version 2')
    })

    it('should clear baseline', () => {
      EditBaselineStore.setBaseline(chatKey, new Map([['src/App.tsx', 'content']]))
      expect(EditBaselineStore.getBaseline(chatKey)).toBeDefined()

      EditBaselineStore.clearBaseline(chatKey)
      expect(EditBaselineStore.getBaseline(chatKey)).toBeUndefined()
    })

    it('should return baseline as plain object', () => {
      EditBaselineStore.setBaseline(chatKey, new Map([
        ['src/App.tsx', 'content A'],
        ['src/utils.ts', 'content B'],
      ]))

      const obj = EditBaselineStore.getBaselineObject(chatKey)
      expect(obj).toEqual({
        'src/App.tsx': 'content A',
        'src/utils.ts': 'content B',
      })
    })

    it('should return undefined for empty baseline', () => {
      const obj = EditBaselineStore.getBaselineObject(chatKey)
      expect(obj).toBeUndefined()
    })
  })

  describe('markCallIdsHandled', () => {
    it('should mark call IDs as handled', () => {
      EditBaselineStore.recordEdit(chatKey, {
        callId: 'call-1',
        path: 'src/App.tsx',
        beforeContent: 'A',
        afterContent: 'B',
        isNewFile: false,
      })

      EditBaselineStore.markCallIdsHandled(chatKey, ['call-1'])

      expect(EditBaselineStore.isCallIdHandled(chatKey, 'call-1')).toBe(true)
      expect(EditBaselineStore.getPendingEdits(chatKey)).toHaveLength(0)
    })

    it('should handle multiple call IDs at once', () => {
      EditBaselineStore.recordEdit(chatKey, {
        callId: 'call-1',
        path: 'src/App.tsx',
        beforeContent: 'A',
        afterContent: 'B',
        isNewFile: false,
      })

      EditBaselineStore.recordEdit(chatKey, {
        callId: 'call-2',
        path: 'src/utils.ts',
        beforeContent: 'X',
        afterContent: 'Y',
        isNewFile: false,
      })

      EditBaselineStore.markCallIdsHandled(chatKey, ['call-1', 'call-2'])

      expect(EditBaselineStore.getPendingEdits(chatKey)).toHaveLength(0)
      expect(EditBaselineStore.isCallIdHandled(chatKey, 'call-1')).toBe(true)
      expect(EditBaselineStore.isCallIdHandled(chatKey, 'call-2')).toBe(true)
    })

    it('should return set of handled call IDs', () => {
      EditBaselineStore.markCallIdsHandled(chatKey, ['call-1', 'call-2'])

      const handled = EditBaselineStore.getHandledCallIds(chatKey)
      expect(handled.has('call-1')).toBe(true)
      expect(handled.has('call-2')).toBe(true)
      expect(handled.has('call-3')).toBe(false)
    })
  })

  describe('isAgentCreatedFile', () => {
    it('should detect files created by agent (empty beforeContent)', () => {
      EditBaselineStore.recordEdit(chatKey, {
        callId: 'call-1',
        path: 'src/NewComponent.tsx',
        beforeContent: '',
        afterContent: 'export const NewComponent = () => <div />',
        isNewFile: true,
      })

      expect(EditBaselineStore.isAgentCreatedFile(chatKey, 'src/NewComponent.tsx')).toBe(true)
    })

    it('should detect files created by agent (isNewFile flag)', () => {
      EditBaselineStore.recordEdit(chatKey, {
        callId: 'call-1',
        path: 'src/NewComponent.tsx',
        beforeContent: '',
        afterContent: 'content',
        isNewFile: true,
      })

      expect(EditBaselineStore.isAgentCreatedFile(chatKey, 'src/NewComponent.tsx')).toBe(true)
    })

    it('should not mark existing files as agent-created', () => {
      EditBaselineStore.recordEdit(chatKey, {
        callId: 'call-1',
        path: 'src/App.tsx',
        beforeContent: 'existing content',
        afterContent: 'modified content',
        isNewFile: false,
      })

      expect(EditBaselineStore.isAgentCreatedFile(chatKey, 'src/App.tsx')).toBe(false)
    })

    it('should not mark file as agent-created if baseline exists', () => {
      // Set baseline first (simulating "Keep All")
      EditBaselineStore.setBaseline(chatKey, new Map([
        ['src/Component.tsx', 'baseline content'],
      ]))

      // Now record an edit
      EditBaselineStore.recordEdit(chatKey, {
        callId: 'call-1',
        path: 'src/Component.tsx',
        beforeContent: '',
        afterContent: 'new content',
        isNewFile: true, // This should be ignored since baseline exists
      })

      expect(EditBaselineStore.isAgentCreatedFile(chatKey, 'src/Component.tsx')).toBe(false)
    })

    it('should return false for unknown files', () => {
      expect(EditBaselineStore.isAgentCreatedFile(chatKey, 'src/Unknown.tsx')).toBe(false)
    })
  })

  describe('getAggregatedChanges', () => {
    it('should aggregate multiple edits to same file', () => {
      EditBaselineStore.recordEdit(chatKey, {
        callId: 'call-1',
        path: 'src/App.tsx',
        beforeContent: 'A',
        afterContent: 'B',
        isNewFile: false,
      })

      EditBaselineStore.recordEdit(chatKey, {
        callId: 'call-2',
        path: 'src/App.tsx',
        beforeContent: 'B',
        afterContent: 'C',
        isNewFile: false,
      })

      const aggregated = EditBaselineStore.getAggregatedChanges(chatKey)
      const appChange = aggregated.get('src/App.tsx')

      expect(appChange).toBeDefined()
      expect(appChange?.beforeContent).toBe('A') // Earliest before
      expect(appChange?.afterContent).toBe('C') // Latest after
      expect(appChange?.callIds).toContain('call-1')
      expect(appChange?.callIds).toContain('call-2')
    })

    it('should use baseline as beforeContent when available', () => {
      // Set baseline
      EditBaselineStore.setBaseline(chatKey, new Map([
        ['src/App.tsx', 'BASELINE'],
      ]))

      // Record edit (beforeContent is different but baseline should win)
      EditBaselineStore.recordEdit(chatKey, {
        callId: 'call-1',
        path: 'src/App.tsx',
        beforeContent: 'BASELINE',
        afterContent: 'MODIFIED',
        isNewFile: false,
      })

      const aggregated = EditBaselineStore.getAggregatedChanges(chatKey)
      const appChange = aggregated.get('src/App.tsx')

      expect(appChange?.beforeContent).toBe('BASELINE')
    })

    it('should handle new files correctly', () => {
      EditBaselineStore.recordEdit(chatKey, {
        callId: 'call-1',
        path: 'src/NewFile.tsx',
        beforeContent: '',
        afterContent: 'new file content',
        isNewFile: true,
      })

      const aggregated = EditBaselineStore.getAggregatedChanges(chatKey)
      const newFileChange = aggregated.get('src/NewFile.tsx')

      expect(newFileChange?.isNewFile).toBe(true)
      expect(newFileChange?.beforeContent).toBe('')
    })
  })

  describe('resetChat', () => {
    it('should clear all state for a chat', () => {
      EditBaselineStore.recordEdit(chatKey, {
        callId: 'call-1',
        path: 'src/App.tsx',
        beforeContent: 'A',
        afterContent: 'B',
        isNewFile: false,
      })
      EditBaselineStore.setBaseline(chatKey, new Map([['src/App.tsx', 'content']]))
      EditBaselineStore.markCallIdsHandled(chatKey, ['call-old'])

      EditBaselineStore.resetChat(chatKey)

      expect(EditBaselineStore.getPendingEdits(chatKey)).toHaveLength(0)
      expect(EditBaselineStore.getBaseline(chatKey)).toBeUndefined()
      expect(EditBaselineStore.isCallIdHandled(chatKey, 'call-old')).toBe(false)
    })
  })

  describe('isolation between chats', () => {
    it('should keep state separate between different chats', () => {
      const chatKey1 = 'chat-1'
      const chatKey2 = 'chat-2'

      EditBaselineStore.recordEdit(chatKey1, {
        callId: 'call-1',
        path: 'src/App.tsx',
        beforeContent: 'A',
        afterContent: 'B',
        isNewFile: false,
      })

      EditBaselineStore.recordEdit(chatKey2, {
        callId: 'call-2',
        path: 'src/utils.ts',
        beforeContent: 'X',
        afterContent: 'Y',
        isNewFile: false,
      })

      const edits1 = EditBaselineStore.getPendingEdits(chatKey1)
      const edits2 = EditBaselineStore.getPendingEdits(chatKey2)

      expect(edits1).toHaveLength(1)
      expect(edits1[0].path).toBe('src/App.tsx')

      expect(edits2).toHaveLength(1)
      expect(edits2[0].path).toBe('src/utils.ts')

      // Cleanup
      EditBaselineStore.resetChat(chatKey1)
      EditBaselineStore.resetChat(chatKey2)
    })
  })

  describe('stack-based undo/keep workflow', () => {
    it('should handle full Keep All -> more edits -> Undo All workflow', () => {
      // Initial edits
      EditBaselineStore.recordEdit(chatKey, {
        callId: 'call-1',
        path: 'src/App.tsx',
        beforeContent: 'original',
        afterContent: 'first change',
        isNewFile: false,
      })

      // Simulate Keep All: set baseline and mark as handled
      EditBaselineStore.setBaseline(chatKey, new Map([
        ['src/App.tsx', 'first change'],
      ]))
      EditBaselineStore.markCallIdsHandled(chatKey, ['call-1'])

      // More edits after Keep All
      EditBaselineStore.recordEdit(chatKey, {
        callId: 'call-2',
        path: 'src/App.tsx',
        beforeContent: 'first change',
        afterContent: 'second change',
        isNewFile: false,
      })

      // Now undo should use baseline as target, not original
      const aggregated = EditBaselineStore.getAggregatedChanges(chatKey)
      const appChange = aggregated.get('src/App.tsx')

      // beforeContent should be the baseline, not the original
      expect(appChange?.beforeContent).toBe('first change')
      expect(appChange?.afterContent).toBe('second change')
    })

    it('should handle multiple Keep All cycles', () => {
      // First cycle
      EditBaselineStore.recordEdit(chatKey, {
        callId: 'call-1',
        path: 'src/App.tsx',
        beforeContent: 'v1',
        afterContent: 'v2',
        isNewFile: false,
      })
      EditBaselineStore.setBaseline(chatKey, new Map([['src/App.tsx', 'v2']]))
      EditBaselineStore.markCallIdsHandled(chatKey, ['call-1'])

      // Second cycle
      EditBaselineStore.recordEdit(chatKey, {
        callId: 'call-2',
        path: 'src/App.tsx',
        beforeContent: 'v2',
        afterContent: 'v3',
        isNewFile: false,
      })
      EditBaselineStore.setBaseline(chatKey, new Map([['src/App.tsx', 'v3']]))
      EditBaselineStore.markCallIdsHandled(chatKey, ['call-2'])

      // Third cycle - edits after second keep
      EditBaselineStore.recordEdit(chatKey, {
        callId: 'call-3',
        path: 'src/App.tsx',
        beforeContent: 'v3',
        afterContent: 'v4',
        isNewFile: false,
      })

      const aggregated = EditBaselineStore.getAggregatedChanges(chatKey)
      const appChange = aggregated.get('src/App.tsx')

      // Should use latest baseline (v3) as beforeContent
      expect(appChange?.beforeContent).toBe('v3')
      expect(appChange?.afterContent).toBe('v4')
    })
  })
})

