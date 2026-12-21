import assert from 'node:assert/strict'
import test from 'node:test'

import {
  RendererWindowContextStore,
} from '../../src/renderer/features/native-shell/renderer-window-context-store.ts'

test('renderer window context store publishes the resolved native window kind', () => {
  const store = new RendererWindowContextStore()
  let notifications = 0
  const unsubscribe = store.subscribe(() => { notifications += 1 })

  assert.deepEqual(store.getSnapshot(), {
    context: { mode: 'browser' },
    ready: false,
    revision: 0,
  })

  const context = {
    completionTarget: 'https://example.com/callback',
    mode: 'page-popup' as const,
    title: 'Sign in',
    url: 'https://example.com/login',
  }
  assert.equal(store.resolve(context), true)
  assert.deepEqual(store.getSnapshot(), {
    context,
    ready: true,
    revision: 1,
  })
  assert.equal(notifications, 1)

  assert.equal(store.resolve(context), false)
  assert.equal(notifications, 1)
  unsubscribe()
})

test('window bootstrap and native shell share one context IPC and retry failures', async () => {
  const store = new RendererWindowContextStore()
  await assert.rejects(store.load(async () => { throw Error('unavailable') }))
  let reads = 0
  const read = async () => {
    reads++
    return { mode: 'browser' as const }
  }
  const early = store.load(read)
  assert.equal(store.load(read), early)
  const context = await early
  assert.equal(await store.load(read), context)
  store.resolve(context)
  assert.equal(await store.load(read), context)
  assert.equal(reads, 1)
})
