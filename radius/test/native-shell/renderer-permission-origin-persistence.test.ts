import assert from 'node:assert/strict'
import test from 'node:test'

import {
  RendererPermissionPromptSession,
  type RendererPermissionPromptRequest,
  type RendererPermissionPromptTarget,
} from '../../src/renderer/features/permissions/renderer-permission-prompt-session.ts'
import type { PermissionPopoverDecision } from '../../src/shared/permissions/contracts.ts'

const flush = () => new Promise<void>((resolve) => setImmediate(resolve))
const anchor = { x: 10, y: 20, width: 24, height: 24 }

function fixture(origin: string, storedSetting = 'ask') {
  const reads: unknown[][] = []
  const writes: unknown[][] = []
  const responses: unknown[] = []
  let request: ((event: RendererPermissionPromptRequest) => void) | null = null
  let complete!: (decision: PermissionPopoverDecision) => void
  let shown = 0
  const presentation = new Promise<PermissionPopoverDecision>((resolve) => { complete = resolve })
  const target: RendererPermissionPromptTarget = {
    id: 7,
    url: 'https://embedding.example.test/',
    isDestroyed: false,
    prompts: {
      onRequest(handler) {
        request = handler
        return () => { request = null }
      },
    },
    contentSettings: {
      async get(...args) { reads.push(args); return storedSetting },
      async set(...args) { writes.push(args) },
    },
  }
  const session = new RendererPermissionPromptSession({
    now: () => 100,
    hide: () => {},
    show: () => { shown += 1; return presentation },
  })
  session.updateTarget(target)
  session.start()
  function emit(kind = 'permission-geolocation') {
    assert(request, 'test target must still be subscribed')
    request({
      id: 'owned-permission',
      kind,
      origin: 'https://embedding.example.test/',
      payload: { requestingOrigin: origin },
      defaultAction: 'deny',
      respond: async response => { responses.push(response) },
    })
  }
  return { session, target, emit, complete, reads, writes, responses, shown: () => shown }
}

for (const [origin, expectedPattern] of [
  ['http://127.0.0.1:18779/page', 'http://127.0.0.1:18779'],
  ['https://192.0.2.1/path', 'https://192.0.2.1:443'],
  ['http://127.1:18779/path', 'http://127.0.0.1:18779'],
  ['http://0x7f000001:18779/path', 'http://127.0.0.1:18779'],
  ['http://2130706433:18779/path', 'http://127.0.0.1:18779'],
  ['http://[::1]:18779/path', 'http://[::1]:18779'],
  ['https://[2001:db8::1]:8443/path', 'https://[2001:db8::1]:8443'],
  ['https://EXAMPLE.test:8443/path', 'https://example.test:8443'],
  ['https://sub.example.test/page', 'https://sub.example.test:443'],
  ['http://localhost:18779/page', 'http://localhost:18779'],
]) {
  test(`permission session persists the requesting origin's exact pattern: ${origin}`, async t => {
    const f = fixture(origin)
    t.after(() => f.session.stop())
    f.emit()
    await flush()
    assert.equal(f.session.getSnapshot()?.requestingOrigin, new URL(origin).origin)
    assert.deepEqual(f.reads, [['geolocation', new URL(origin).origin]])
    const opened = f.session.presentAtAnchor('owned-permission', anchor, { tabId: 7, cellId: 'cell-7' })
    assert.equal(f.shown(), 1)
    assert.deepEqual(f.writes, [], 'no persistence before an explicit Allow decision')
    assert.deepEqual(f.responses, [], 'do not grant while presentation is unresolved')
    f.complete('allow')
    assert.equal(await opened, true)
    assert.deepEqual(f.writes, [['geolocation', expectedPattern, 'allow']])
    assert.deepEqual(f.responses, [{ decision: 'grant', persist: true }])
    assert.equal(f.session.getSnapshot(), null)
  })
}

for (const decision of ['not-now', 'dismiss'] as const) {
  test(`permission session never writes an allow pattern for ${decision}`, async t => {
    const f = fixture('http://[::1]:18779')
    t.after(() => f.session.stop())
    f.emit()
    await flush()
    const opened = f.session.presentAtAnchor('owned-permission', anchor)
    f.complete(decision)
    assert.equal(await opened, true)
    assert.deepEqual(f.writes, [])
    assert.deepEqual(f.responses, [decision === 'not-now'
      ? { decision: 'ask-again-later', persist: false }
      : { decision: 'deny' }])
  })
}

for (const storedSetting of ['allow', 'block']) {
  test(`permission session reads an existing ${storedSetting} using the IP origin without rewriting it`, async t => {
    const f = fixture('http://127.1:18779/page', storedSetting)
    t.after(() => f.session.stop())
    f.emit()
    await flush()
    assert.deepEqual(f.reads, [['geolocation', 'http://127.0.0.1:18779']])
    assert.deepEqual(f.writes, [])
    assert.equal(f.shown(), 0)
    assert.deepEqual(f.responses, [{ decision: storedSetting === 'allow' ? 'grant' : 'deny', persist: true }])
  })
}

for (const revoke of ['stop', 'replace-target'] as const) {
  test(`permission session rejects a late IP-origin Allow after ${revoke}`, async () => {
    const f = fixture('http://127.0.0.1:18779')
    try {
      f.emit()
      await flush()
      const opened = f.session.presentAtAnchor('owned-permission', anchor)
      assert.equal(f.shown(), 1)
      if (revoke === 'stop') f.session.stop()
      else f.session.updateTarget(null)
      f.complete('allow')
      assert.equal(await opened, false)
      assert.deepEqual(f.writes, [], 'revoked ownership cannot persist a grant')
      assert.deepEqual(f.responses, [{ decision: 'deny' }])
    } finally {
      f.session.stop()
    }
  })
}

test('protocol-handler Allow retains its accept response and never writes a site permission pattern', async t => {
  const f = fixture('http://127.0.0.1:18779')
  t.after(() => f.session.stop())
  f.emit('permission-protocol-handler')
  await flush()
  const opened = f.session.presentAtAnchor('owned-permission', anchor)
  f.complete('allow')
  assert.equal(await opened, true)
  assert.deepEqual(f.reads, [])
  assert.deepEqual(f.writes, [])
  assert.deepEqual(f.responses, [{ accept: true }])
})
