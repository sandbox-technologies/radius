import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import { createWindowProjectionQueue, enqueueWindowProjection } from '../../src/renderer/browser-runtime/window-projection-queue'

function channel() {
  let posts = 0, closes = 0
  const value = {
    port1: { onmessage: null as (() => void) | null, close: () => { closes++ } },
    port2: { postMessage: () => { posts++ }, close: () => { closes++ } },
  }
  return { value, deliver: () => value.port1.onmessage?.(), posts: () => posts, closes: () => closes }
}

test('window projection batches ordered jobs into one document task', () => {
  const c = channel(), calls: number[] = []
  const q = createWindowProjectionQueue(c.value, error => { throw error })
  q.enqueue(() => calls.push(1)); q.enqueue(() => calls.push(2))
  assert.equal(c.posts(), 1)
  assert.deepEqual(calls, [])
  c.deliver()
  assert.deepEqual(calls, [1, 2])
  q.dispose()
})

test('reentrant jobs use the next task and one failed job does not discard siblings', () => {
  const c = channel(), calls: number[] = [], errors: unknown[] = []
  const failure = new Error('projection failed')
  const q = createWindowProjectionQueue(c.value, error => errors.push(error))
  q.enqueue(() => { calls.push(1); q.enqueue(() => calls.push(3)); throw failure })
  q.enqueue(() => calls.push(2))
  c.deliver()
  assert.deepEqual(calls, [1, 2])
  assert.deepEqual(errors, [failure])
  assert.equal(c.posts(), 2)
  c.deliver()
  assert.deepEqual(calls, [1, 2, 3])
  q.dispose()
})

test('document disposal fences queued and reentrant work and closes both ports once', () => {
  const c = channel(), calls: number[] = []
  const q = createWindowProjectionQueue(c.value, error => { throw error })
  q.enqueue(() => { calls.push(1); q.enqueue(() => calls.push(3)); q.dispose() })
  q.enqueue(() => calls.push(2))
  const lateDelivery = c.value.port1.onmessage!
  c.deliver()
  q.enqueue(() => calls.push(4)); lateDelivery(); q.dispose()
  assert.deepEqual(calls, [1])
  assert.equal(c.posts(), 2)
  assert.equal(c.closes(), 2)
  assert.equal(c.value.port1.onmessage, null)
})

test('a window queue is created before native delivery and does not need its microtask checkpoint or vsync', () => {
  const source = readFileSync(new URL('../../src/renderer/browser-runtime/window-projection-queue.ts', import.meta.url), 'utf8')
  const compiled = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText
  const c = channel(), calls: number[] = []
  let created = 0, unload: (() => void) | undefined
  const exports = {} as { enqueueWindowProjection: (job: () => void) => void }
  vm.runInNewContext(compiled, {
    exports,
    queueMicrotask: () => assert.fail('must not depend on a native callback microtask checkpoint'),
    window: {
      MessageChannel: class { constructor() { created++; return c.value } },
      addEventListener: (event: string, callback: () => void) => {
        assert.equal(event, 'unload'); unload = callback
      },
      requestAnimationFrame: () => assert.fail('hidden windows need no animation frame'),
    },
  })
  assert.equal(created, 1, 'the channel belongs to module initialization, not the caller')
  exports.enqueueWindowProjection(() => calls.push(1))
  exports.enqueueWindowProjection(() => calls.push(2))
  c.deliver()
  assert.deepEqual(calls, [1, 2])
  unload!()
  exports.enqueueWindowProjection(() => calls.push(3))
  assert.equal(c.posts(), 1)
})

test('standalone Node consumers keep the asynchronous microtask contract', async () => {
  let called = false
  enqueueWindowProjection(() => { called = true })
  assert.equal(called, false)
  await Promise.resolve()
  assert.equal(called, true)
})
