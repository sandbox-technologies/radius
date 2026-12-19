import assert from 'node:assert/strict'
import { test } from 'node:test'
import { scheduleChatCreationReady } from '../../src/renderer/internal-pages/chat/creation-ready'

test('unseeded restores do not request a frame or touch the document', () => {
  assert.equal(scheduleChatCreationReady(undefined), undefined)
})

test('only a live creation publishes its generation after two frames', t => {
  const root = { dataset: {} as Record<string, string> }
  const doc = { documentElement: root }
  const queue = new Map<number, FrameRequestCallback>()
  let next = 0
  const frame = () => {
    const work = Array.from(queue.values())
    queue.clear()
    for (const run of work) run(0)
  }
  const globals = { document: doc, requestAnimationFrame: (run: FrameRequestCallback) => {
    queue.set(++next, run)
    return next
  }, cancelAnimationFrame: (id: number) => queue.delete(id) }
  for (const [name, value] of Object.entries(globals)) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, value })
    t.after(() => {
      if (prior) Object.defineProperty(globalThis, name, prior)
      else Reflect.deleteProperty(globalThis, name)
    })
  }
  scheduleChatCreationReady('first')?.()
  const cleanup = scheduleChatCreationReady('second')
  frame()
  cleanup?.()
  frame()
  assert.deepEqual(root.dataset, {})
  scheduleChatCreationReady('obsolete')
  frame()
  doc.documentElement = { dataset: {} }
  frame()
  assert.deepEqual(root.dataset, {})
  assert.deepEqual(doc.documentElement.dataset, {})
  scheduleChatCreationReady('current')
  frame()
  assert.deepEqual(doc.documentElement.dataset, {})
  frame()
  assert.equal(doc.documentElement.dataset.radiusChatCreationReady, 'current')
  assert.equal(scheduleChatCreationReady('current'), undefined)
  assert.equal(queue.size, 0)
})
