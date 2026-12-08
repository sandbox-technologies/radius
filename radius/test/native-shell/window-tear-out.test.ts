import assert from 'node:assert/strict'
import test from 'node:test'
import { WindowTearOutService } from '../../src/main/browser-runtime/window-tear-out'
import type { BrowserWindowModel } from '@inspector/browser-runtime'
import type { CommitTearOutPreviewRequest } from '../../src/shared/tabs/tab-tearout'

function fixture() {
  let allowed = true
  const commits: CommitTearOutPreviewRequest[] = [], cancelled: string[] = []
  const model: BrowserWindowModel = { revision: 9, layoutRevision: 3, ids: [11, 12, 13], activeTabId: 12,
    states: [{ id: 11, title: 'first' }, { id: 12 }, { id: 13 }], groups: [],
    layout: { slots: [], activeSlotId: null, focusedCellId: null } }
  const port = { read: () => model, authorize: () => () => allowed, preview: {
    begin: async () => ({ previewSessionId: 'preview', sourceTabIds: [11, 12] }),
    update: () => {}, cancel: async ({ previewSessionId }: { previewSessionId: string }) => { cancelled.push(previewSessionId) },
    commit: async (request: CommitTearOutPreviewRequest) => { commits.push(request) },
  } }
  const service = new WindowTearOutService(port)
  const intent = (phase: string, sequence: number) => ({ action: 'tab-tear-out', phase, sequence, operationId: 'drag', tabId: 11,
    pointer: { x: 10, y: 10 }, tabRect: { x: 10, y: 10, width: 200, height: 30 } })
  return { service, port, model, commits, cancelled, intent, revoke: () => { allowed = false } }
}

test('main drag commits native captured IDs and fresh observations without renderer layout or ACK', async () => {
  const f = fixture()
  await f.service.execute('intent', f.intent('begin', 0))
  f.model.revision = 10
  await f.service.execute('intent', f.intent('commit', 1))
  assert.equal(f.commits.length, 1)
  const result = f.commits[0]
  assert.deepEqual(result.tabs?.map(tab => tab.tabId), [11, 12])
  assert.equal(result.sourceRevision, 10)
  assert.equal(result.closeSourceWindow, false)
  assert.equal(result.layout, undefined)
  assert.equal(result.tabs?.[1].active, true)
  await f.service.execute('intent', f.intent('commit', 2))
  assert.equal(f.commits.length, 1)
})

test('main drag rejects revoked or removed sources and discards their preview', async () => {
  for (const change of ['revoke', 'remove'] as const) {
    const f = fixture()
    await f.service.execute('intent', f.intent('begin', 0))
    if (change === 'revoke') f.revoke()
    else f.model.ids = [11, 13]
    await assert.rejects(f.service.execute('intent', f.intent('commit', 1)))
    assert.equal(f.commits.length, 0)
    assert.deepEqual(f.cancelled, ['preview'])
  }
})

test('main drag closes only a fully moved source and disposal cancels without transferring', async () => {
  const f = fixture()
  f.model.ids = [11, 12]
  await f.service.execute('intent', f.intent('begin', 0))
  await f.service.execute('intent', f.intent('commit', 1))
  assert.equal(f.commits[0].closeSourceWindow, true)
  const other = fixture()
  await other.service.execute('intent', other.intent('begin', 0))
  other.service.dispose()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(other.commits.length, 0)
  assert.ok(other.cancelled.includes('preview'))
})

test('main drag refuses absent native capture identity and invalid pointer events', async () => {
  const f = fixture()
  f.port.preview.begin = async () => ({ previewSessionId: 'preview', sourceTabIds: [] })
  await assert.rejects(f.service.execute('intent', f.intent('begin', 0)), /capture/)
  assert.equal(f.commits.length, 0)
  assert.deepEqual(f.cancelled, ['preview'])
  await assert.rejects(f.service.execute('intent', { ...f.intent('begin', 1), pointer: { x: NaN, y: 1 } }), /Invalid/)
})
