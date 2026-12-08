import assert from 'node:assert/strict'
import test from 'node:test'
import { SyncLifecycle } from '../../src/main/features/sync/sync-lifecycle'

test('sync stays cold through subscription/auth events and quit, then starts once on demand', async () => {
  let loads = 0, starts = 0, stops = 0, changes = 0, releases = 0
  const lifecycle = new SyncLifecycle(async () => {
    loads++
    return { start: () => { starts++ }, stop: () => { stops++ }, accountChanged: () => { changes++ },
      subscribe: () => () => { releases++ } }
  }, error => assert.fail(String(error)))
  const off = lifecycle.subscribe(() => {})
  lifecycle.accountChanged(); lifecycle.stop()
  assert.equal(loads, 0)
  lifecycle.start(); lifecycle.start()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(loads, 1); assert.equal(starts, 1)
  lifecycle.accountChanged(); assert.equal(changes, 1)
  off(); assert.equal(releases, 1)
  lifecycle.stop(); assert.equal(stops, 1)
})

test('quit and unsubscription during import cannot start sync or strand a listener', async () => {
  let resolveLoad: (service: { start(): void; stop(): void; accountChanged(): void; subscribe(): () => void }) => void = () => {}
  let starts = 0, subscriptions = 0
  const lifecycle = new SyncLifecycle(() => new Promise(resolve => { resolveLoad = resolve }), error => assert.fail(String(error)))
  const off = lifecycle.subscribe(() => {})
  lifecycle.start(); off(); lifecycle.stop()
  resolveLoad({ start: () => { starts++ }, stop: () => {}, accountChanged: () => {},
    subscribe: () => { subscriptions++; return () => {} } })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(starts, 0); assert.equal(subscriptions, 0)
})

test('failed deferred sync can retry without duplicate subscriptions', async () => {
  let loads = 0, starts = 0
  const failures: unknown[] = []
  const lifecycle = new SyncLifecycle(async () => {
    if (++loads === 1) throw Error('load failed')
    return { start: () => { starts++ }, stop: () => {}, accountChanged: () => {}, subscribe: () => () => {} }
  }, error => { failures.push(error) })
  lifecycle.start()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(failures.length, 1)
  lifecycle.start()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(starts, 1); assert.equal(loads, 2)
})
