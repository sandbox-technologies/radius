import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { withPausedRenderer } from './fixtures/with-paused-renderer.cjs'

class DebuggerFixture extends EventEmitter {
  attached = false
  paused = false
  calls = []
  wakeCompleted = false
  mode = 'idle'
  failure = new Error('command failed')
  isAttached() { return this.attached }
  attach(version) { assert.equal(version, '1.3'); this.attached = true }
  detach() { this.attached = false; this.wake?.(); this.emit('detach', {}, 'target closed') }
  pause() { this.paused = true; this.emit('message', {}, 'Debugger.paused', {}) }
  async sendCommand(method, params) {
    this.calls.push(method)
    if (method === 'Debugger.enable' && this.mode === 'enable-error') throw this.failure
    if (method === 'Debugger.pause') {
      if (this.mode === 'pause-error') throw this.failure
      if (this.mode === 'late-pause') return await new Promise(resolve => { this.acknowledge = resolve })
      if (this.mode === 'busy') this.pause()
      if (this.mode === 'detach') this.detach()
    }
    if (method === 'Runtime.evaluate') {
      assert.deepEqual(params, { expression: 'void 0' })
      if (this.mode === 'wake-error') throw this.failure
      if (this.mode === 'missing-event') return {}
      this.pause()
      await new Promise(resolve => { this.wake = resolve })
      this.wakeCompleted = true
    }
    if (method === 'Debugger.resume') {
      if (this.mode === 'resume-error') throw this.failure
      this.paused = false
      this.wake?.()
    }
    return {}
  }
}

function assertClean(client) {
  assert.equal(client.isAttached(), false)
  assert.equal(client.listenerCount('message'), 0)
  assert.equal(client.listenerCount('detach'), 0)
}

for (const mode of ['idle', 'busy']) {
  test(`confirmed pause encloses the operation for ${mode} renderer`, async () => {
    const client = new DebuggerFixture(); client.mode = mode
    let operations = 0
    assert.equal(await withPausedRenderer({ debugger: client }, async () => {
      operations++
      assert.equal(client.paused, true)
      assert.equal(client.wakeCompleted, false)
      assert.equal(client.calls.includes('Debugger.resume'), false)
      return 42
    }), 42)
    assert.equal(operations, 1)
    assert.equal(client.paused, false)
    assert.equal(client.calls.includes('Runtime.evaluate'), mode === 'idle')
    assertClean(client)
  })
}

for (const mode of ['enable-error', 'pause-error', 'wake-error', 'detach', 'missing-event']) {
  test(`${mode} cannot run the operation or retain listeners`, async () => {
    const client = new DebuggerFixture(); client.mode = mode
    let operations = 0
    await assert.rejects(withPausedRenderer({ debugger: client }, () => { operations++ }, { timeoutMs: 20 }),
      mode === 'detach' ? /detached before pause/ : mode === 'missing-event' ? /did not confirm pause/ : error => error === client.failure)
    assert.equal(operations, 0)
    assertClean(client)
  })
}

test('an operation failure still resumes and detaches, preserving the error', async () => {
  const client = new DebuggerFixture(), failure = new Error('native assertion failed')
  await assert.rejects(withPausedRenderer({ debugger: client }, () => { throw failure }), error => error === failure)
  assert.equal(client.paused, false)
  assertClean(client)
})

test('resume failure detaches and is reported without masking an operation failure', async () => {
  for (const bodyFails of [false, true]) {
    const client = new DebuggerFixture(); client.mode = 'resume-error'
    const failure = new Error('native assertion failed')
    await assert.rejects(withPausedRenderer({ debugger: client }, () => {
      if (bodyFails) throw failure
    }), error => error === (bodyFails ? failure : client.failure))
    assertClean(client)
  }
})

test('an existing debugger is never replaced or detached', async () => {
  const client = new DebuggerFixture(); client.attached = true
  await assert.rejects(withPausedRenderer({ debugger: client }, () => assert.fail('must not run')), /already has a debugger/)
  assert.equal(client.attached, true)
  assert.deepEqual(client.calls, [])
})

test('a late acknowledgement after timeout cannot schedule renderer work', async () => {
  const client = new DebuggerFixture(); client.mode = 'late-pause'
  await assert.rejects(withPausedRenderer({ debugger: client }, () => assert.fail('must not run'),
    { timeoutMs: 20 }), /did not confirm pause/)
  client.acknowledge({})
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(client.calls.includes('Runtime.evaluate'), false)
  assertClean(client)
})
