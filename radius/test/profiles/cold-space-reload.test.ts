import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { prepareSpaceWithReloadProtection } from '../../src/main/features/profiles/window-manager/cold-space-reload'

class Target extends EventEmitter {
  phase = 'checkpointed'
  checkpointBytes = 900
  pid = 0
  loading = false
  destroyed = false
  acquired = 0
  released: number[] = []
  isDestroyed() { return this.destroyed }
  getOSProcessId() { return this.pid }
  isLoadingMainFrame() { return this.loading }
  getRestorableHostState() { return { phase: this.phase, checkpointBytes: this.checkpointBytes } }
  _acquireBackgroundRendering() { return ++this.acquired }
  _releaseBackgroundRendering(id: number) { this.released.push(id); return true }
  load() {
    this.phase = 'restoring'
    this.loading = true
    this.pid = 123
    this.emit('did-start-loading')
  }
}

test('protect only the pending cold reload and preserve native preparation ownership', async () => {
  const target = new Target()
  let cancelled = 0
  const ready = Promise.resolve(true)
  const preparation = prepareSpaceWithReloadProtection(target, () => {
    assert.equal(target.acquired, 0)
    target.load()
    return { ready, cancel() { cancelled++ } }
  })
  assert.equal(target.acquired, 1)
  assert.equal(preparation.ready, ready)
  target.emit('did-finish-load')
  assert.deepEqual(target.released, [1])
  assert.equal(await preparation.ready, true)
  preparation.cancel()
  assert.equal(cancelled, 1)
  assert.deepEqual(target.released, [1])
  assert.deepEqual(target.eventNames(), [])
})

test('a warm switch does not inspect retirement state or attach listeners', () => {
  const target = new Target()
  target.pid = 1
  target.getRestorableHostState = () => assert.fail('unnecessary retirement query')
  const native = { ready: Promise.resolve(true), cancel() {} }
  assert.equal(prepareSpaceWithReloadProtection(target, () => native), native)
  assert.deepEqual(target.eventNames(), [])
})

test('no lease for a foreign load, missing checkpoint, or unsupported runtime', async () => {
  for (const mode of ['foreign', 'empty', 'unsupported']) {
    const target = new Target()
    if (mode === 'empty') target.checkpointBytes = 0
    if (mode === 'unsupported') Object.defineProperty(target, '_releaseBackgroundRendering', { value: undefined })
    const preparation = prepareSpaceWithReloadProtection(target, () => {
      if (mode === 'foreign') { target.phase = 'ready'; target.emit('did-start-loading') }
      else target.load()
      return { ready: Promise.resolve(false), cancel() {} }
    })
    assert.equal(await preparation.ready, false)
    assert.equal(target.acquired, 0)
    assert.deepEqual(target.eventNames(), [])
  }
})

test('settlement, cancellation, load stop and renderer loss remove protection exactly once', async () => {
  for (const outcome of ['cancel', 'render-process-gone', 'did-stop-loading', 'reject', 'refuse']) {
    const target = new Target()
    let cancelCount = 0
    const failure = Error('failed switch')
    const preparation = prepareSpaceWithReloadProtection(target, () => {
      target.load()
      return { ready: outcome === 'reject' ? Promise.reject(failure) : Promise.resolve(false), cancel() { cancelCount++ } }
    })
    if (outcome === 'cancel') preparation.cancel()
    else if (outcome !== 'reject' && outcome !== 'refuse') target.emit(outcome)
    if (outcome === 'reject') await assert.rejects(preparation.ready, error => error === failure)
    else assert.equal(await preparation.ready, false)
    assert.deepEqual(target.released, [1])
    assert.deepEqual(target.eventNames(), [])
    assert.equal(cancelCount, outcome === 'cancel' ? 1 : 0)
  }
})

test('a second switch can protect a restore already in progress', async () => {
  const target = new Target()
  target.load()
  const preparation = prepareSpaceWithReloadProtection(target, () => ({ ready: Promise.resolve(true), cancel() {} }))
  assert.equal(target.acquired, 1)
  await preparation.ready
  assert.deepEqual(target.released, [1])
  assert.deepEqual(target.eventNames(), [])
})

test('the guard deadline never cancels a pending switch or leaves a later load armed', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const started of [false, true]) {
    const target = new Target()
    const { promise, resolve } = Promise.withResolvers<boolean>()
    const preparation = prepareSpaceWithReloadProtection(target, () => ({
      ready: promise, cancel: () => assert.fail('unexpected cancellation'),
    }))
    if (started) target.load()
    t.mock.timers.tick(14_999)
    assert.equal(target.released.length, 0)
    t.mock.timers.tick(1)
    assert.deepEqual(target.eventNames(), [])
    target.load()
    assert.equal(target.acquired, started ? 1 : 0)
    assert.deepEqual(target.released, started ? [1] : [])
    resolve(true)
    assert.equal(await preparation.ready, true)
  }
})

test('destruction drops subscriptions without calling back into a destroyed host', () => {
  const target = new Target()
  const preparation = prepareSpaceWithReloadProtection(target, () => ({
    ready: Promise.resolve(false), cancel() {},
  }))
  target.load()
  target.destroyed = true
  target.emit('destroyed')
  preparation.cancel()
  assert.deepEqual(target.eventNames(), [])
  assert.deepEqual(target.released, [])
})

test('a load completing during acquisition releases the returned token once', async () => {
  const target = new Target()
  target._acquireBackgroundRendering = () => {
    target.emit('did-finish-load')
    return 89
  }
  const preparation = prepareSpaceWithReloadProtection(target, () => {
    target.load()
    return { ready: Promise.resolve(true), cancel() {} }
  })
  assert.equal(await preparation.ready, true)
  preparation.cancel()
  assert.deepEqual(target.released, [89])
  assert.deepEqual(target.eventNames(), [])
})

test('native lease errors do not replace the actual readiness or cancellation result', async t => {
  const warnings = t.mock.method(console, 'warn', () => {})
  for (const fail of ['acquire', 'release']) {
    const target = new Target()
    if (fail === 'acquire') target._acquireBackgroundRendering = () => { throw Error('unavailable') }
    else target._releaseBackgroundRendering = () => { throw Error('already destroyed') }
    const preparation = prepareSpaceWithReloadProtection(target, () => {
      target.load()
      return { ready: Promise.resolve(true), cancel() {} }
    })
    assert.equal(await preparation.ready, true)
    preparation.cancel()
    assert.deepEqual(target.eventNames(), [])
  }
  assert.equal(warnings.mock.callCount(), 2)
})

test('synchronous failure after starting the reload releases protection', () => {
  const target = new Target()
  assert.throws(() => prepareSpaceWithReloadProtection(target, () => {
    target.load()
    throw Error('no host')
  }), /no host/)
  assert.deepEqual(target.released, [1])
  assert.deepEqual(target.eventNames(), [])
})
