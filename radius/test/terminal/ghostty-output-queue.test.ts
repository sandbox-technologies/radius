import assert from 'node:assert/strict'
import test from 'node:test'
import { OutputQueue } from '../../../packages/ghostty-terminal/src/output-queue.ts'

test('reset from an output observer cannot corrupt the replacement queue', async () => {
  const seen: string[] = []
  const queue = new OutputQueue(data => {
    seen.push(String(data))
    if (data === 'old') { queue.clear(); queue.enqueue('replacement') }
  }, () => {})
  queue.enqueue('old')
  queue.enqueue('discarded')
  queue.step()
  assert.equal(queue.pendingCharacters, 'replacement'.length)
  await queue.flush()
  assert.deepEqual(seen, ['old', 'replacement'])
})

test('empty write callbacks acknowledge preceding output, not merely enqueueing', async () => {
  const order: string[] = []
  const queue = new OutputQueue(data => order.push(String(data)), () => {})
  queue.enqueue('before')
  queue.enqueue('', () => order.push('ack'))
  assert.deepEqual(order, [])
  await queue.flush()
  assert.deepEqual(order, ['before', 'ack'])
})

test('reset from a resize barrier keeps replacement data and cancels the old tail', async () => {
  const seen: string[] = []
  const queue = new OutputQueue(data => seen.push(String(data)), () => {})
  queue.enqueue('old')
  queue.runAfterOutput(() => { queue.clear(); queue.enqueue('replacement') })
  queue.enqueue('discarded')
  queue.step(); queue.step()
  assert.equal(queue.pendingCharacters, 'replacement'.length)
  await queue.flush()
  assert.deepEqual(seen, ['old', 'replacement'])
})

test('disposing from a pressure notification leaves no phantom work', async () => {
  const queue = new OutputQueue(() => {}, paused => { if (paused) queue.clear() })
  queue.enqueue('x'.repeat(512 * 1024))
  await queue.flush()
  assert.equal(queue.hasPending, false)
  assert.equal(queue.pendingCharacters, 0)
})

test('recovering from parser failure does not reject the new queue waiters', async () => {
  const seen: string[] = [], failures: unknown[] = []
  let replacement: Promise<void> | undefined
  const queue = new OutputQueue(data => {
    if (data === 'bad') throw new Error('bad payload')
    seen.push(String(data))
  }, paused => {
    if (paused) { queue.clear(); queue.enqueue('recovered'); replacement = queue.flush() }
  }, error => failures.push(error))
  queue.enqueue('bad')
  const rejected = assert.rejects(queue.flush(), /bad payload/)
  queue.step()
  await rejected
  await replacement
  assert.deepEqual(seen, ['recovered'])
  assert.equal(failures.length, 1)
})

test('a replacement queue can pause again from the old queue release notification', async () => {
  const pressure: boolean[] = []
  let replaced = false
  const queue = new OutputQueue(() => {}, paused => {
    pressure.push(paused)
    if (!paused && !replaced) { replaced = true; queue.enqueue('y'.repeat(512 * 1024)) }
  })
  queue.enqueue('x'.repeat(512 * 1024))
  queue.clear()
  await queue.flush()
  assert.deepEqual(pressure, [true, false, true, false])
})

test('grid barriers stay between old and new output, including an action-only tail', async () => {
  const order: string[] = []
  const queue = new OutputQueue(data => order.push(String(data)), () => {})
  queue.runAfterOutput(() => order.push('immediate'))
  queue.enqueue('old grid')
  queue.runAfterOutput(() => order.push('resize'))
  assert.equal(queue.step(), true)
  assert.equal(queue.pendingCharacters, 0)
  assert.equal(queue.hasPending, true)
  let flushed = false
  const flush = queue.flush().then(() => { flushed = true })
  await Promise.resolve()
  assert.equal(flushed, false, 'a trailing grid barrier is still work')
  queue.enqueue('new grid')
  await flush
  assert.deepEqual(order, ['immediate', 'old grid', 'resize', 'new grid'])
  assert.equal(queue.hasPending, false)
})

test('clearing a queue cancels pending grid barriers', async () => {
  let resized = false
  const queue = new OutputQueue(() => {}, () => {})
  queue.enqueue('old')
  queue.runAfterOutput(() => { resized = true })
  const flush = queue.flush()
  queue.clear()
  await flush
  assert.equal(resized, false)
})

test('cooperative output is lossless, ordered, bounded per slice and applies backpressure', async () => {
  const parts: string[] = [], pressure: boolean[] = []
  const queue = new OutputQueue(data => { assert(data.length <= 16 * 1024); parts.push(String(data)) }, paused => pressure.push(paused))
  const payload = '日本語👩‍💻'.repeat(100_000)
  queue.enqueue(payload); queue.enqueue('tail')
  assert.deepEqual(pressure, [true])
  await queue.flush()
  assert.equal(parts.join(''), payload + 'tail')
  assert.deepEqual(pressure, [true, false])
  assert.equal(queue.pendingCharacters, 0)
})

test('one broken parser does not strand other terminals', async () => {
  const error = new Error('parser failure'), failures: unknown[] = [], output: string[] = []
  const broken = new OutputQueue(() => { throw error }, () => {}, e => failures.push(e))
  const healthy = new OutputQueue(data => output.push(String(data)), () => {})
  broken.enqueue('bad'); healthy.enqueue('good')
  await assert.rejects(broken.flush(), /parser failure/)
  await healthy.flush()
  assert.deepEqual(output, ['good']); assert.deepEqual(failures, [error])
  assert.equal(broken.pendingCharacters, 3)
  broken.clear()
})

test('queues share turns and disposal releases pressure and pending flushes', async () => {
  const order: string[] = [], pressure: boolean[] = []
  const a = new OutputQueue(() => order.push('a'), p => pressure.push(p))
  const b = new OutputQueue(() => order.push('b'), () => {})
  a.enqueue('x'.repeat(600_000)); b.enqueue('y')
  await b.flush()
  assert(order.indexOf('b') < 2)
  const flush = a.flush(); a.clear(); await flush
  assert.deepEqual(pressure, [true, false])
})
