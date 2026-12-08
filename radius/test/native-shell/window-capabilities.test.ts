import assert from 'node:assert/strict'
import test from 'node:test'
import { BrowserWindowSession, WindowCapabilities, type WindowCapability } from '@inspector/browser-runtime'

const descriptor = { id: 'downloads', title: 'Downloads', commands: [{ id: 'list', title: 'List downloads' }] }
const model = { revision: 0, layoutRevision: 0, ids: [], activeTabId: null, states: [], groups: [],
  layout: { slots: [], activeSlotId: null, focusedCellId: null } }

test('prepared input capabilities execute before returning to the keyboard event queue', async () => {
  let calls = 0, loads = 0
  const registry = new WindowCapabilities([{ descriptor, load: async () => {
    loads++
    return { execute: async () => { calls++ }, dispose() {} }
  } }])
  await registry.prepare('downloads')
  assert.equal(calls, 0, 'preparation does not perform commands')
  const pending = registry.execute('downloads', 'list')
  assert.equal(calls, 1, 'native focus can be taken synchronously')
  await pending
  await assert.rejects(registry.execute('downloads', 'list', undefined, () => false), /not authorized/)
  assert.equal(calls, 1)
  assert.equal(loads, 1)
  registry.dispose()
  await assert.rejects(registry.prepare('downloads'), /disposed/)
})

test('describing capabilities never loads implementations; concurrent first commands load once', async () => {
  let loads = 0, disposals = 0
  const registry = new WindowCapabilities([{ descriptor, load: async () => {
    loads++
    return { execute: async (_command, argument) => argument, dispose() { disposals++ } }
  } }])
  assert.equal(registry.descriptors[0].id, 'downloads')
  assert(Object.isFrozen(registry.descriptors[0].commands))
  assert.equal(loads, 0)
  assert.deepEqual(await Promise.all([registry.execute('downloads', 'list', 1), registry.execute('downloads', 'list', 2)]), [1, 2])
  assert.equal(loads, 1)
  registry.dispose(); registry.dispose()
  assert.equal(disposals, 1)
  await assert.rejects(registry.execute('downloads', 'list'), /disposed/)
})

test('unknown commands fail before initialization and failed initialization can retry', async () => {
  let loads = 0
  const registry = new WindowCapabilities([{ descriptor, load: async () => {
    if (++loads === 1) throw Error('temporarily unavailable')
    return { execute: async () => 7, dispose() {} }
  } }])
  await assert.rejects(registry.execute('downloads', 'erase'), /Unsupported/)
  assert.equal(loads, 0)
  await assert.rejects(registry.execute('downloads', 'list'), /temporarily unavailable/)
  assert.equal(await registry.execute('downloads', 'list'), 7)
  registry.dispose()
})

test('disposing during initialization aborts, disposes the late service, and never invokes it', async () => {
  let resolve!: (service: WindowCapability) => void
  let signal: AbortSignal | undefined, disposals = 0, commands = 0
  const registry = new WindowCapabilities([{ descriptor, load: value => {
    signal = value
    return new Promise(done => { resolve = done })
  } }])
  const pending = registry.execute('downloads', 'list')
  await Promise.resolve()
  registry.dispose()
  assert.equal(signal?.aborted, true)
  resolve({ execute: async () => { commands++ }, dispose: () => { disposals++ } })
  await assert.rejects(pending, /disposed/)
  assert.equal(commands, 0)
  assert.equal(disposals, 1)
})

test('window authorization applies to capabilities before and after lazy initialization', async () => {
  let allowed = false, calls = 0
  let resolve!: (service: WindowCapability) => void
  const session = new BrowserWindowSession({ read: () => model, observe: () => () => {}, execute: async () => {},
    authorize: () => allowed, capabilities: [{ descriptor, load: () => new Promise(done => { resolve = done }) }],
  })
  session.start()
  const command = { type: 'capability' as const, capability: 'downloads', command: 'list' }
  await assert.rejects(session.execute(command), /not authorized/)
  allowed = true
  const pending = session.execute(command)
  await Promise.resolve()
  allowed = false
  resolve({ execute: async () => { calls++ }, dispose() {} })
  await assert.rejects(pending, /not authorized/)
  assert.equal(calls, 0)
  session.dispose()
})

test('one faulty capability cleanup or logger cannot strand the other services', async () => {
  let disposed = 0
  const session = new BrowserWindowSession({ read: () => model, observe: () => () => { throw Error('observer cleanup') },
    execute: async () => {}, capabilities: ['one', 'two'].map(id => ({ descriptor: { ...descriptor, id },
      load: async () => ({ execute: async () => {}, dispose() { disposed++; throw Error('cleanup') } }),
    })),
  }, () => { throw Error('logger') })
  session.start()
  for (const capability of ['one', 'two']) await session.execute({ type: 'capability', capability, command: 'list' })
  session.dispose()
  assert.equal(disposed, 2)
  assert.throws(session.getSnapshot, /not running/)
})
