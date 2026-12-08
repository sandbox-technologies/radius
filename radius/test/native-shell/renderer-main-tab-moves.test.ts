import assert from 'node:assert/strict'
import test from 'node:test'
import { startWindowSession } from '../../src/renderer/browser-runtime/window-session'
import { RendererSidebarTabDragService } from '../../src/renderer/features/tabs/runtime/renderer-sidebar-tab-drag-service'

test('managed drag releases presentation then sends one main intent without observer quarantine or workspace repair', async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window'), owner = {}
  const commands: unknown[] = [], events: string[] = []
  let unload = () => {}, reject = false, receipt: unknown = { acceptedRevision: 8, acceptedLayoutRevision: 5 }
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    webContents: {}, addEventListener: (_event: string, listener: () => void) => { unload = listener },
    browserShell: { windowSession: {
      connect: async () => ({ revision: 1, model: { revision: 7, layoutRevision: 4, ids: [1, 2], activeTabId: 1,
        states: [{ id: 1 }, { id: 2 }], groups: [], layout: { slots: [], activeSlotId: null, focusedCellId: null } } }),
      subscribe: () => () => {}, disconnect: async () => {},
      command: async (_token: string, command: unknown) => {
        events.push('command'); commands.push(command)
        if (reject) throw Error('native refused')
        return receipt
      },
    } },
  } })
  const service = new RendererSidebarTabDragService()
  const forbidden = () => { throw Error('Managed move reached renderer ownership') }
  try {
    await startWindowSession()
    service.bind(owner, { workspaceModel: { moveTabsToSlot: forbidden }, foldNativeSnapshot: forbidden, presentCommitted: forbidden })
    assert.deepEqual(await service.moveTabToSidebarSlot([1], 1, null, {
      anchorTabId: 2, anchorPosition: 'after', targetPinned: false,
      onBeforeAuthoritativeSnapshotFold: () => { events.push('preview') },
    }), { acceptedRevision: 8, acceptedLayoutRevision: 5 })
    assert.deepEqual(events, ['preview', 'command'])
    assert.deepEqual(JSON.parse(JSON.stringify(commands)), [{ type: 'capability', capability: 'tab-moves', command: 'move', argument: {
      tabIds: [1], index: 1, targetGroup: null, expectedRevision: 7, anchorTabId: 2, anchorPosition: 'after', targetPinned: false,
    } }])
    assert.equal(service.quarantineNativeSnapshot({ revision: 8 } as BrowserShellElectronWebContentsCurrentWindowSnapshot), false)
    reject = true
    await assert.rejects(service.moveTabToSidebarSlot([1], 1, null, { expectedRevision: 6 }), /native refused/)
    assert.equal(commands.length, 2, 'a stale/rejected plan cannot replay locally')
    reject = false; receipt = {}
    await assert.rejects(service.moveTabToSidebarSlot([1], 1, null), /Invalid main-owned move receipt/)
    service.release(owner)
    assert.equal(await service.moveTabToSidebarSlot([1], 1, null), null)
    assert.equal(commands.length, 3)
  } finally {
    service.release(owner); unload()
    if (previous) Object.defineProperty(globalThis, 'window', previous)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})
