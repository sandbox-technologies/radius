import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { onWindowClosed } from '../../src/main/browser-runtime/window-lifetime'

test('window services share one close observer and may independently detach', () => {
  const window = Object.assign(new EventEmitter(), { isDestroyed: (): boolean => false })
  const calls: number[] = []
  const off = Array.from({ length: 30 }, (_, id) => onWindowClosed(window, () => { calls.push(id) }))
  assert.equal(window.listenerCount('closed'), 1)
  off[4](); off[4]()
  window.emit('closed')
  assert.equal(window.listenerCount('closed'), 0)
  assert.deepEqual(calls, Array.from({ length: 30 }, (_, id) => id).filter(id => id !== 4))
  window.emit('closed')
  assert.equal(calls.length, 29)
})

test('detaching the final observer removes it; a later owner receives its own lifetime', () => {
  const window = Object.assign(new EventEmitter(), { isDestroyed: (): boolean => false })
  const off = onWindowClosed(window, () => assert.fail('Detached cleanup'))
  off()
  assert.equal(window.listenerCount('closed'), 0)
  let count = 0
  onWindowClosed(window, () => { count++ })
  window.emit('closed')
  assert.equal(count, 1)
  window.isDestroyed = () => true
  onWindowClosed(window, () => { count++ })()
  assert.equal(count, 2)
  assert.equal(window.listenerCount('closed'), 0)
})

test('duplicate callbacks are independent and a failed service cannot prevent other cleanup', t => {
  const report = t.mock.method(console, 'error', () => {})
  const window = Object.assign(new EventEmitter(), { isDestroyed: (): boolean => false })
  let count = 0
  const callback = () => { count++ }
  const off = onWindowClosed(window, callback)
  onWindowClosed(window, () => { throw Error('broken service') })
  onWindowClosed(window, callback)
  off()
  window.emit('closed')
  assert.equal(count, 1)
  assert.equal(report.mock.callCount(), 1)
})
