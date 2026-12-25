import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ProfileSpaceReadinessDeferredError,
  ProfileSpaceSwitchCancelledError,
} from '../../src/main/features/profiles/window-manager/profile-spaces-controller'
import {
  NativeShellAttachTimeoutError,
  NativeShellNotRequestedError,
} from '../../src/main/features/native-shell/native-shell-readiness'
import {
  classifyBeforeShowFailure,
  createShowAfterReadyGate,
} from '../../src/main/windows/show-after-ready'

class FakeWindow {
  destroyed = false
  visible = false
  isDestroyed(): boolean { return this.destroyed }
  isVisible(): boolean { return this.visible }
}

function harness(beforeShow?: (window: FakeWindow) => Promise<void>, requestedShow = true) {
  const window = new FakeWindow()
  const shown: FakeWindow[] = []
  const records: Array<{ event: string, attributes: Record<string, unknown> }> = []
  const logged: unknown[] = []
  const trigger = createShowAfterReadyGate({
    window,
    windowId: 7,
    requestedShow,
    presentationWindow: () => window,
    beforeShow,
    show: host => { host.visible = true; shown.push(host) },
    record: (event, attributes) => records.push({ event, attributes }),
    debug: () => {},
    logError: (_message, error) => logged.push(error),
  })
  const failure = () => records.find(record => record.event === 'browser-window:before-show:failed')?.attributes
  return { window, shown, records, logged, trigger, failure }
}

const settle = () => new Promise(resolve => setImmediate(resolve))

test('a window is shown when its before-show preparation fails (#615)', async () => {
  const error = new Error('Could not prepare Space space-a')
  const { window, shown, logged, trigger, failure } = harness(() => Promise.reject(error))
  trigger('ready-to-show')
  await settle()
  assert.deepEqual(shown, [window])
  assert.deepEqual(failure(), { windowId: 7, reason: 'ready-to-show', errorName: 'Error', outcome: 'failed', show: true })
  assert.deepEqual(logged, [error])
})

for (const [label, make, outcome] of [
  ['a Space page still on sign-in or first-run', () => new ProfileSpaceReadinessDeferredError(), 'deferred'],
  ['a sidebar attach that timed out', () => new NativeShellAttachTimeoutError(3, 'threw'), 'timeout'],
  ['several Spaces failing at once', () => new AggregateError([new Error('a'), new Error('b')], 'Could not prepare Spaces: a, b'), 'aggregate'],
] as const) {
  test(`a window is shown after ${label}`, async () => {
    const { window, shown, trigger, failure } = harness(() => Promise.reject(make()))
    trigger('ready-to-show')
    await settle()
    assert.deepEqual(shown, [window])
    assert.equal(failure()?.outcome, outcome)
    assert.equal(failure()?.show, true)
  })
}

test('a cancelled preparation does not show the window', async () => {
  const { shown, trigger, failure } = harness(() => Promise.reject(new ProfileSpaceSwitchCancelledError()))
  trigger('ready-to-show')
  await settle()
  assert.deepEqual(shown, [])
  assert.equal(failure()?.outcome, 'cancelled')
  assert.equal(failure()?.show, false)
})

test('a window destroyed while preparing is not shown when preparation then fails', async () => {
  let reject!: (error: Error) => void
  const { window, shown, trigger } = harness(() => new Promise((_resolve, fail) => { reject = fail }))
  trigger('ready-to-show')
  window.destroyed = true
  reject(new Error('page gone'))
  await settle()
  assert.deepEqual(shown, [])
})

test('the failure record carries no error message', async () => {
  const { trigger, failure } = harness(() => Promise.reject(new Error('Could not prepare Spaces: Work, Personal')))
  trigger('ready-to-show')
  await settle()
  assert(!JSON.stringify(failure()).includes('Work'))
})

test('a successful preparation shows the window once, however many ready signals arrive', async () => {
  let calls = 0
  const { window, shown, trigger, records } = harness(async () => { calls++ })
  trigger('ready-to-show')
  trigger('native-window-session-ready')
  await settle()
  trigger('did-fail-load')
  await settle()
  assert.equal(calls, 1)
  assert.deepEqual(shown, [window])
  assert.deepEqual(records.map(record => record.event),
    ['browser-window:before-show:begin', 'browser-window:before-show:ready'])
})

test('a window without before-show work is shown immediately', () => {
  const { window, shown, trigger } = harness()
  trigger('ready-to-show')
  assert.deepEqual(shown, [window])
})

test('a window created hidden is never shown by a ready signal', async () => {
  const { shown, trigger } = harness(() => Promise.reject(new Error('x')), false)
  trigger('ready-to-show')
  await settle()
  assert.deepEqual(shown, [])
})

test('failure categories follow the real error classes', () => {
  assert.equal(classifyBeforeShowFailure(new ProfileSpaceSwitchCancelledError()), 'cancelled')
  assert.equal(classifyBeforeShowFailure(Object.assign(new Error('stop'), { name: 'AbortError' })), 'cancelled')
  assert.equal(classifyBeforeShowFailure(new ProfileSpaceReadinessDeferredError()), 'deferred')
  assert.equal(classifyBeforeShowFailure(new NativeShellNotRequestedError()), 'deferred')
  assert.equal(classifyBeforeShowFailure(new NativeShellAttachTimeoutError(1)), 'timeout')
  assert.equal(classifyBeforeShowFailure(new AggregateError([])), 'aggregate')
  assert.equal(classifyBeforeShowFailure('not an error'), 'failed')
  assert.equal(classifyBeforeShowFailure(undefined), 'failed')
})
