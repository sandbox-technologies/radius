import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import type { WebContents } from 'electron'

import { TerminalEventSubscribers } from '../../src/main/lib/terminal/terminal-event-subscribers.ts'

class Subscriber extends EventEmitter {
  destroyed = false
  isDestroyed() { return this.destroyed }
  asWebContents() { return this as unknown as WebContents }
  destroy() {
    this.destroyed = true
    this.emit('destroyed')
  }
}

test('10,000 terminal mount/unmount cycles leave no extra lifecycle listeners or targets', () => {
  const registry = new TerminalEventSubscribers()
  const target = new Subscriber()
  const unrelated = () => undefined
  target.on('destroyed', unrelated)
  for (let i = 0; i < 10_000; i++) {
    const channels = [`data:${i}`, `state:${i}`]
    for (const channel of channels) registry.subscribe(channel, target.asWebContents())
    assert.equal(target.listenerCount('destroyed'), 2)
    assert.equal(target.listenerCount('did-navigate'), 1)
    assert.equal(target.listenerCount('render-process-gone'), 1)
    for (const channel of channels) registry.unsubscribe(channel, target.asWebContents())
    for (const channel of channels) assert.equal(registry.get(channel), undefined)
    assert.deepEqual(target.listeners('destroyed'), [unrelated])
    assert.equal(target.listenerCount('did-navigate'), 0)
    assert.equal(target.listenerCount('render-process-gone'), 0)
  }
  assert.equal(target.getMaxListeners(), 10)
})

test('many terminals in one renderer share one lifecycle listener; duplicate subscriptions are idempotent', () => {
  const registry = new TerminalEventSubscribers()
  const target = new Subscriber()
  for (let i = 0; i < 100; i++) {
    registry.subscribe(`channel:${i}`, target.asWebContents())
    registry.subscribe(`channel:${i}`, target.asWebContents())
    assert.equal(registry.get(`channel:${i}`)?.size, 1)
  }
  assert.equal(target.listenerCount('destroyed'), 1)
  registry.unsubscribe('channel:0', target.asWebContents())
  registry.unsubscribe('channel:0', target.asWebContents())
  assert.equal(target.listenerCount('destroyed'), 1)
  target.destroy()
  for (let i = 0; i < 100; i++) assert.equal(registry.get(`channel:${i}`), undefined)
  assert.equal(target.listenerCount('destroyed'), 0)
  assert.equal(target.listenerCount('did-navigate'), 0)
  assert.equal(target.listenerCount('render-process-gone'), 0)
  registry.subscribe('after-destroy', target.asWebContents())
  assert.equal(registry.get('after-destroy'), undefined)
})

test('reload discards old subscriptions but same-document and subframe navigation preserve them', () => {
  const registry = new TerminalEventSubscribers()
  const target = new Subscriber()
  registry.subscribe('data', target.asWebContents())
  registry.subscribe('state', target.asWebContents())
  for (const details of [
    { isMainFrame: false, isSameDocument: false },
    { isMainFrame: true, isSameDocument: true },
  ]) {
    target.emit('did-start-navigation', details)
    assert.equal(registry.get('data')?.has(target.asWebContents()), true)
  }
  target.emit('did-navigate', {})
  assert.equal(registry.get('data'), undefined)
  assert.equal(registry.get('state'), undefined)
  assert.equal(target.listenerCount('destroyed'), 0)
  assert.equal(target.listenerCount('did-navigate'), 0)
  assert.equal(target.listenerCount('render-process-gone'), 0)
  registry.subscribe('data', target.asWebContents())
  assert.equal(registry.get('data')?.has(target.asWebContents()), true)
  assert.equal(target.listenerCount('destroyed'), 1)
  registry.remove(target.asWebContents())
  registry.remove(target.asWebContents())
  assert.equal(target.listenerCount('destroyed'), 0)
})

test('removing a subscriber preserves other renderers on the same channels', () => {
  const registry = new TerminalEventSubscribers()
  const first = new Subscriber()
  const second = new Subscriber()
  for (const target of [first, second]) {
    registry.subscribe('data', target.asWebContents())
    registry.subscribe('state', target.asWebContents())
  }
  first.destroy()
  for (const channel of ['data', 'state']) {
    assert.deepEqual([...registry.get(channel)!], [second.asWebContents()])
  }
  assert.equal(second.listenerCount('destroyed'), 1)
  second.destroy()
  assert.equal(registry.get('data'), undefined)
  assert.equal(registry.get('state'), undefined)
})

test('an aborted main-frame navigation does not disconnect the live terminal document', () => {
  const registry = new TerminalEventSubscribers()
  const target = new Subscriber()
  registry.subscribe('data', target.asWebContents())
  registry.subscribe('state', target.asWebContents())
  target.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  target.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'https://aborted.test/', true)
  assert.equal(registry.get('data')?.has(target.asWebContents()), true)
  assert.equal(registry.get('state')?.has(target.asWebContents()), true)
})

test('renderer crash releases subscriptions even if its WebContents survives', () => {
  const registry = new TerminalEventSubscribers()
  const target = new Subscriber()
  registry.subscribe('data', target.asWebContents())
  target.emit('render-process-gone', {}, { reason: 'crashed' })
  assert.equal(registry.get('data'), undefined)
  assert.equal(target.listenerCount('destroyed'), 0)
  assert.equal(target.listenerCount('did-navigate'), 0)
  assert.equal(target.listenerCount('render-process-gone'), 0)
})
