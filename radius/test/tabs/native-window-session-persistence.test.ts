import assert from 'node:assert/strict'
import test from 'node:test'
import { NativeWindowSessionPersistence, type WindowSessionPersistencePolicy } from '../../src/main/features/tabs/native-window-session-persistence'
import { nativeSessionSnapshot, type NativeSessionCapture } from '../../src/main/features/tabs/native-session-snapshot'
import type { BrowserShellTabSessionSnapshot } from '../../src/shared/tabs/tab-session'

function capture(): NativeSessionCapture {
  return { modelRevision: '1', layoutRevision: '1', presentationRevision: '1', windowId: 1, flags: 0, warnings: 0,
    sessionJSON: JSON.stringify({ schemaVersion: 1, window: {
      tabs: [{ id: 'tab-0', browserTabId: 10, url: 'https://example.test/', restoreDisposition: 'eager' }], groups: [], activeTabId: 'tab-0',
      layout: { slots: [{ id: 'slot', root: { kind: 'leaf', id: 'cell', tabId: 'tab-0' } }], activeSlotId: 'slot', focusedCellId: 'cell' },
    } }) }
}

function setup() {
  let changed = () => {}, closed = () => {}, captures = 0, released = 0, nextTimer = 0, yields = 0
  let policy: WindowSessionPersistencePolicy = { revision: 1, excludedBrowserTabIds: new Set() }
  let readCapture = async () => capture()
  let accepted = true
  let prepare = async () => {}
  const timers = new Map<number, () => void>()
  const writes: BrowserShellTabSessionSnapshot[] = [], errors: unknown[] = []
  const service = new NativeWindowSessionPersistence({
    capture: () => { captures++; return readCapture() }, policy: () => policy,
    persist: async (capture, excluded, current) => {
      const snapshot = nativeSessionSnapshot(capture, excluded)
      await prepare()
      if (!current()) return 'stale'
      if (!accepted) throw Error('Native session store rejected the snapshot')
      writes.push(snapshot)
      return 'written'
    },
    observe: (change, close) => { changed = change; closed = close; return () => { released++ } },
    report: error => errors.push(error),
    schedule: callback => { const id = ++nextTimer; timers.set(id, callback); return id },
    cancel: id => { timers.delete(id as number) },
    yield: async () => { yields++ },
  })
  return { service, writes, errors, timers, captures: () => captures, released: () => released, yields: () => yields,
    change: () => changed(), close: () => closed(), policy: (next: WindowSessionPersistencePolicy) => { policy = next },
    capture: (next: () => Promise<NativeSessionCapture>) => { readCapture = next }, rejectWrite: () => { accepted = false },
    prepare: (next: () => Promise<void>) => { prepare = next },
  }
}

test('window owns subscription and coalesced native persistence without an attached UI', async () => {
  const f = setup(); f.service.start(); f.service.start()
  assert.equal(f.timers.size, 1)
  f.change(); f.change()
  assert.equal(f.timers.size, 1)
  assert.equal(await f.service.flush(), true)
  assert.equal(f.timers.size, 0)
  assert.equal(f.captures(), 1)
  assert.deepEqual(f.writes[0].tabs.map(tab => tab.browserTabId), [10])
  f.close(); f.service.dispose()
  assert.equal(f.released(), 1)
  await assert.rejects(f.service.flush(), /closed/)
  assert.throws(() => f.service.start(), /closed/)
})

test('concurrent final flushes share one native capture and write', async () => {
  const f = setup(); f.service.start()
  let resolve: (value: NativeSessionCapture) => void = () => {}
  f.capture(() => new Promise(done => { resolve = done }))
  const first = f.service.flush(), second = f.service.flush()
  assert.equal(first, second)
  resolve(capture())
  assert.deepEqual(await Promise.all([first, second]), [true, true])
  assert.equal(f.writes.length, 1)
})

test('disposal before start cannot attach a late persistence observer', async () => {
  const f = setup()
  f.service.dispose()
  assert.throws(() => f.service.start(), /closed/)
  await assert.rejects(f.service.flush(), /closed/)
  assert.equal(f.timers.size, 0)
  assert.equal(f.captures(), 0)
})

test('stale native capture retries only its explicit fence and never writes the stale result', async () => {
  const f = setup(); f.service.start()
  let attempts = 0
  f.capture(async () => { if (++attempts < 3) throw new Error('Native browser session changed during capture'); return capture() })
  await f.service.flush()
  assert.equal(attempts, 3); assert.equal(f.yields(), 2); assert.equal(f.writes.length, 1)
})

test('application policy changes force a new capture, including exclusion and release', async () => {
  const f = setup(); f.service.start()
  f.capture(async () => {
    if (f.captures() === 1) f.policy({ revision: 2, excludedBrowserTabIds: new Set([10]) })
    return capture()
  })
  await f.service.flush()
  assert.equal(f.captures(), 2)
  assert.deepEqual(f.writes[0].tabs, [])
  f.policy({ revision: 3, excludedBrowserTabIds: new Set() })
  await f.service.flush()
  assert.deepEqual(f.writes[1].tabs.map(tab => tab.browserTabId), [10])
})

test('close during capture prevents a late profile write', async () => {
  const f = setup(); f.service.start()
  f.capture(async () => { f.close(); return capture() })
  await assert.rejects(f.service.flush(), /closed/)
  assert.equal(f.writes.length, 0)
})

test('failure and perpetual native churn are bounded and do not overwrite the last session', async () => {
  const f = setup(); f.service.start()
  f.capture(async () => { throw new Error('Native browser session changed during capture') })
  await assert.rejects(f.service.flush(), /changed during capture/)
  assert.equal(f.captures(), 5)
  assert.equal(f.yields(), 4)
  f.capture(async () => { throw new Error('Missing native API') })
  await assert.rejects(f.service.flush(), /Missing native API/)
  assert.equal(f.captures(), 6)
  assert.equal(f.writes.length, 0)
})

test('privacy, policy and native-store failures fail closed', async () => {
  const f = setup(); f.service.start()
  f.capture(async () => ({ ...capture(), flags: 1 }))
  await assert.rejects(f.service.flush(), /private/)
  f.capture(async () => capture())
  f.policy({ revision: -1, excludedBrowserTabIds: new Set() })
  await assert.rejects(f.service.flush(), /policy revision/)
  f.policy({ revision: 2, excludedBrowserTabIds: new Set() }); f.rejectWrite()
  await assert.rejects(f.service.flush(), /store rejected/)
  assert.equal(f.writes.length, 0)
})

test('policy changes while the worker prepares retry without committing stale data', async () => {
  const f = setup(); f.service.start()
  f.prepare(async () => {
    if (f.captures() === 1) f.policy({ revision: 2, excludedBrowserTabIds: new Set([10]) })
  })
  await f.service.flush()
  assert.equal(f.captures(), 2)
  assert.equal(f.writes.length, 1)
  assert.deepEqual(f.writes[0].tabs, [])
})

test('close while the worker prepares never commits', async () => {
  const f = setup(); f.service.start()
  f.prepare(async () => { f.close() })
  await assert.rejects(f.service.flush(), /closed/)
  assert.equal(f.writes.length, 0)
})

test('a quit joining a write after a tab closes flushes the new membership', async () => {
  const f = setup()
  f.service.start()
  let final: Promise<boolean> | undefined
  f.prepare(async () => {
    if (final) return
    f.change()
    final = f.service.flush()
  })
  await f.service.flush()
  assert.equal(await final, true)
  assert.equal(f.captures(), 2)
})
