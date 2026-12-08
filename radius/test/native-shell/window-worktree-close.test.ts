import assert from 'node:assert/strict'
import test from 'node:test'
import { closeNativeWorktreeTabs } from '../../src/main/browser-runtime/window-worktree-close'
import type { BrowserWindowModel } from '@inspector/browser-runtime'
import type { NativeSessionWindow } from '@inspector/browser-runtime/electron'

const scope = { workspaceId: 'owned', rootPath: '/checkout', operationId: 'delete', tabIds: [1, 2, 3] }
function fixture() {
  const model: BrowserWindowModel = { revision: 1, layoutRevision: 1, ids: [1, 2, 3], activeTabId: 1,
    states: [{ id: 1, groupId: 7 }, { id: 2, metadata: { radius: { tabExtras: { workspaceId: 'owned' } } } }, { id: 3 }],
    groups: [{ id: 7, collapsed: false, metadataJson: JSON.stringify({ radius: { group: { projectId: 'project:%2Fcheckout' } } }) }],
    layout: { slots: [], activeSlotId: null, focusedCellId: null } }
  const calls: unknown[] = []
  const window = { isDestroyed: () => false, getBrowserTabModelSnapshot: () => model,
    requestCloseBrowserTabsSession: async (ids, options, prompt, authorize) => {
      calls.push({ ids, options })
      assert.equal(authorize(1), true); assert.equal(authorize(2), true); assert.equal(authorize(3), false)
      let accepted = false
      prompt(1, false, value => { accepted = value })
      assert.equal(accepted, true)
      model.groups.length = 0
      assert.equal(authorize(1), false, 'scope ownership must be rechecked during native close')
      return { closedTabIds: [1, 2], blockedTabIds: [], windowDestroyed: false,
        acceptedRevision: 2, acceptedLayoutRevision: 2, ids: [3], activeTabId: 3,
        results: { 1: { closed: true }, 2: { closed: true } } }
    },
  } satisfies Pick<NativeSessionWindow, 'isDestroyed' | 'getBrowserTabModelSnapshot' | 'requestCloseBrowserTabsSession'>
  return { window: window as unknown as NativeSessionWindow, model, calls }
}
test('explicit worktree deletion closes only owned native tabs without renderer IPC or undo capture', async () => {
  const f = fixture()
  await closeNativeWorktreeTabs(f.window, scope)
  assert.deepEqual(f.calls, [{ ids: [1, 2], options: { captureTabIds: [] } }])
})
test('empty reconciliation and a destroyed window do not attempt a close', async () => {
  const f = fixture()
  await closeNativeWorktreeTabs(f.window, { ...scope, tabIds: [] })
  f.window.isDestroyed = () => true
  await closeNativeWorktreeTabs(f.window, scope)
  assert.deepEqual(f.calls, [])
})
test('missing native close or malformed protection metadata rejects without a renderer fallback', async () => {
  const f = fixture()
  f.window.requestCloseBrowserTabsSession = undefined
  await assert.rejects(closeNativeWorktreeTabs(f.window, scope), /unavailable/)
  f.model.groups[0].metadataJson = '{malformed'
  await assert.rejects(closeNativeWorktreeTabs(f.window, scope))
  assert.deepEqual(f.calls, [])
})
