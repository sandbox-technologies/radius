import assert from 'node:assert/strict'
import { once } from 'node:events'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { renameSync } from 'node:fs'
import { app, session } from 'electron'
import process from 'node:process'
import console from 'node:console'

const root = process.env.RADIUS_UNDO_ASAR_TEST_ROOT
if (!root) throw Error('An isolated test profile is required')
app.setPath('userData', join(root, 'profile'))
app.whenReady().then(async () => {
  const native = session.fromPartition('persist:undo-asar')
  const other = session.fromPartition('persist:undo-other')
  const capture = '{"schemaVersion":1,"window":{"tabs":[{"id":"native-1","url":"https://undo.test"}],"groups":[]}}'
  native.recordBrowserRecentlyClosedTab({ id: 'existing-native', closedAt: 1, url: 'https://native.test', nativeSessionJSON: capture })
  const closedWindow = (id, closedAt) => ({
    id, closedAt,
    window: {
      id: 'window-' + id, updatedAt: closedAt, activeTabId: 'child', groups: [],
      tabs: [
        { id: 'parent', url: 'https://undo.test/parent', pinned: true },
        { id: 'child', url: 'https://undo.test/child', openerTabId: 'parent' },
      ],
    },
  })
  const nativeWindow = closedWindow('native-closed', 2)
  const workerWindow = closedWindow('worker-closed', 3)
  native.recordBrowserRecentlyClosedWindow(nativeWindow)
  for (const phase of ['write', 'restart']) {
    const worker = new Worker(join(root, 'app.asar/out/main/recently-closed-worker.js'), { execArgv: [] })
    const pending = new Map()
    let sequence = 0
    worker.on('message', reply => {
      const request = pending.get(reply.id)
      if (!request) return
      pending.delete(reply.id)
      if (reply.ok) request.resolve(reply.value)
      else request.reject(Error(reply.error))
    })
    worker.on('error', error => { for (const request of pending.values()) request.reject(error); pending.clear() })
    const call = (method, ...args) => new Promise((resolve, reject) => {
      const id = ++sequence
      pending.set(id, { resolve, reject })
      worker.postMessage({ id, method, args })
    })
    try {
      assert.equal((await call('lookup', native.storagePath, { id: 'existing-native', type: 'tab' })).entry.nativeSessionJSON, capture)
      assert.deepEqual((await call('lookup', native.storagePath, { id: nativeWindow.id, type: 'window' })).entry, nativeWindow)
      if (phase === 'write') {
        await call('record', native.storagePath, [{ type: 'window', entry: workerWindow }])
        await call('record', native.storagePath, [{ type: 'tabGroup', entry: {
          id: 'worker-group', groupId: 'group-id', title: 'Research', closedAt: 4,
          nativeSessionJSON: capture, tabs: [{ id: 'group-tab', closedAt: 2, url: 'https://group.test' }],
        } }])
        const receipt = await call('prepareWindow', {
          storagePath: native.storagePath, sessionId: 'worker-window', active: true,
          windowState: { bounds: { x: 10, y: 20, width: 800, height: 600 } },
          skipPreparedEmpty: false, excludedTabIds: [],
          capture: { modelRevision: '1', layoutRevision: '1', presentationRevision: '1', windowId: 1, flags: 0, warnings: 0,
            sessionJSON: JSON.stringify({ schemaVersion: 1, window: {
              tabs: [{ id: 'native-1', browserTabId: 10, url: 'https://worker.test/', restoreDisposition: 'eager',
                navigationHistory: { activeIndex: 0, entries: [{ url: 'https://worker.test/', pageState: 'YWJj', hasPostData: true, postId: '123' }] } }],
              groups: [], activeTabId: 'native-1',
              layout: { slots: [{ id: 'slot', root: { kind: 'leaf', id: 'cell', tabId: 'native-1' } }], activeSlotId: 'slot', focusedCellId: 'cell' },
            } }),
          },
        })
        assert.equal(receipt.previous, null)
        assert.equal(native.getBrowserTabSession(), null, 'Worker preparation must not commit')
        renameSync(join(native.storagePath, 'BrowserTabSession.json.radius-' + receipt.token + '.tmp'),
          join(native.storagePath, 'BrowserTabSession.json'))
        await call('discardWindow', receipt.token)
      }
      const saved = native.getBrowserTabSession()
      assert.equal(saved.windows[0].id, 'worker-window')
      assert.deepEqual(saved.windows[0].tabs[0].navigationHistory.entries[0],
        { url: 'https://worker.test/', pageState: 'YWJj', hasPostData: true, postId: '123' })
      assert.equal(other.getBrowserTabSession(), null)
      assert.equal((await call('lookup', native.storagePath)).entry.nativeSessionJSON, capture)
      assert.equal(native.getBrowserRecentlyClosedEntries().tabGroups[0].nativeSessionJSON, capture)
      assert.deepEqual(native.getBrowserRecentlyClosedEntries().windows, [workerWindow, nativeWindow])
      assert.deepEqual((await call('list', native.storagePath)).windows, [workerWindow, nativeWindow])
      if (phase === 'restart') {
        await call('remove', native.storagePath, { id: workerWindow.id, type: 'window' })
        assert.deepEqual(native.getBrowserRecentlyClosedEntries().windows, [nativeWindow])
      }
      assert.equal((await call('lookup', other.storagePath)), null)
      assert.equal('nativeSessionJSON' in (await call('list', native.storagePath)).tabGroups[0], false)
      const exit = once(worker, 'exit')
      await call('close')
      assert.equal((await exit)[0], 0)
    } finally { await worker.terminate() }
  }
  console.log('UNDO_ASAR_NATIVE_COMPATIBILITY_PASSED')
  app.exit(0)
}).catch(error => { console.error(error); app.exit(1) })
