import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import type { IpcMainInvokeEvent } from 'electron'
import { createBrowserImportDemandRunner } from '../../src/main/features/profiles/import/lazy-browser-import'

class Sender extends EventEmitter {
  mainFrame = {}
  destroyed = false
  isDestroyed() { return this.destroyed }
}
const event = (sender: Sender, senderFrame = sender.mainFrame) => ({ sender, senderFrame }) as unknown as IpcMainInvokeEvent
const input = { profiles: [] }

test('browser import descriptions stay cold and concurrent first use shares one implementation load', async () => {
  let loads = 0, imports = 0
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  const run = createBrowserImportDemandRunner(async () => { loads++; await wait; return {
    runBrowserImport: async value => { assert.equal(value, input); imports++; return { profiles: [], warnings: [] } },
  } })
  assert.equal(loads, 0)
  const sender = new Sender()
  const requests = Array.from({ length: 20 }, () => run(event(sender), input))
  await Promise.resolve()
  assert.equal(loads, 1); assert.equal(imports, 0)
  assert.equal(sender.listenerCount('did-navigate'), 1, 'one lease per document, not one listener per request')
  release(); await Promise.all(requests)
  assert.equal(imports, 20)
  assert.equal(sender.listenerCount('did-navigate'), 0)
  await run(event(sender), input)
  assert.equal(loads, 1)
})

for (const transition of ['did-navigate', 'render-process-gone', 'destroyed']) {
  test(`a document lost during first import load cannot start work: ${transition}`, async () => {
    let release!: () => void, imports = 0
    const wait = new Promise<void>(resolve => { release = resolve })
    const run = createBrowserImportDemandRunner(async () => { await wait; return {
      runBrowserImport: async () => { imports++; return { profiles: [], warnings: [] } },
    } })
    const sender = new Sender(), request = run(event(sender), input)
    const rejected = assert.rejects(request, /no longer active/)
    sender.emit(transition)
    const replacement = run(event(sender), input)
    release(); await rejected; await replacement
    assert.equal(imports, 1, 'only the replacement document may start its own request')
    assert.deepEqual(sender.eventNames(), [])
  })
}

test('subframes and destroyed senders cannot trigger import initialization', async () => {
  let loads = 0
  const run = createBrowserImportDemandRunner(async () => { loads++; throw Error('unexpected load') })
  const sender = new Sender()
  await assert.rejects(run(event(sender, {}), input), /owning document/)
  sender.destroyed = true
  await assert.rejects(run(event(sender), input), /owning document/)
  assert.equal(loads, 0)
  assert.deepEqual(sender.eventNames(), [])
})

test('cancelled and same-document navigation do not invalidate an import request', async () => {
  const sender = new Sender()
  const run = createBrowserImportDemandRunner(async () => {
    sender.emit('did-start-navigation')
    sender.emit('did-navigate-in-page')
    return { runBrowserImport: async () => ({ profiles: [], warnings: [] }) }
  })
  assert.deepEqual(await run(event(sender), input), { profiles: [], warnings: [] })
  assert.deepEqual(sender.eventNames(), [])
})

test('failed initialization can be requested again, and an import rejection is never replayed', async () => {
  let loads = 0, imports = 0
  const run = createBrowserImportDemandRunner(async () => {
    if (++loads === 1) throw Error('load failed')
    return { runBrowserImport: async () => { imports++; throw Error('import rejected') } }
  })
  const sender = new Sender()
  await assert.rejects(run(event(sender), input), /load failed/)
  await assert.rejects(run(event(sender), input), /import rejected/)
  assert.equal(loads, 2); assert.equal(imports, 1)
  assert.deepEqual(sender.eventNames(), [])
})
