import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { webcrypto } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { residentAgentFixture } from './fixtures/resident-agent.mjs'

test('agent fixture rejects unbounded allocations and CPU duty cycles', () => {
  for (const mebibytes of [0, -1, 1.5, 257, NaN, Infinity]) assert.throws(() => residentAgentFixture({ mebibytes }))
  for (const busyMilliseconds of [-1, 11, NaN]) assert.throws(() => residentAgentFixture({ busyMilliseconds }))
  for (const intervalMilliseconds of [0, 99, 2001, Infinity]) assert.throws(() => residentAgentFixture({ intervalMilliseconds }))
})

test('agent fixture commits memory, advances bounded output, and terminates its worker', () => {
  let source, pulse, worker, stopped = false
  const context = { window: {}, document: { createElement: () => ({ style: {} }), body: { append() {} } },
    Blob: class { constructor(parts) { source = parts.join('') } },
    URL: { createObjectURL: () => 'blob:fixture', revokeObjectURL() {} },
    Worker: class { constructor() { worker = this } terminate() { stopped = true } } }
  runInNewContext(residentAgentFixture({ mebibytes: 1, busyMilliseconds: 0 }), context)
  const workerContext = { crypto: webcrypto, performance, setInterval: callback => { pulse = callback },
    postMessage: data => worker.onmessage({ data }) }
  runInNewContext(source, workerContext)
  assert.equal(context.window.agentSimulation.bytes, 1024 * 1024)
  assert.equal(context.window.agentSimulation.ready, true)
  const checksum = context.window.agentSimulation.checksum
  for (let i = 0; i < 300; i++) pulse()
  assert.equal(context.window.agentSimulation.ticks, 301)
  assert.equal(context.window.agentSimulation.updates, 301)
  assert.equal(context.window.agentSimulation.retainedRecords, 256)
  assert.notEqual(context.window.agentSimulation.checksum, checksum)
  context.window.agentSimulation.stop()
  assert.equal(stopped, true)
})

test('resident switch CLI requires an explicit owned PID and valid inspector configuration', () => {
  const script = fileURLToPath(new URL('../../scripts/lib/resident-switch-audit.mjs', import.meta.url))
  for (const env of [
    { RADIUS_RESIDENT_AUDIT_PID: '', RADIUS_RESIDENT_AUDIT_RESULT: 'unused' },
    { RADIUS_RESIDENT_AUDIT_PID: '1', RADIUS_RESIDENT_AUDIT_PORT: '65536', RADIUS_RESIDENT_AUDIT_RESULT: 'unused' },
    { RADIUS_RESIDENT_AUDIT_PID: '1', RADIUS_RESIDENT_AUDIT_RESULT: '' },
  ]) {
    const result = spawnSync(process.execPath, [script], {
      env: { ...process.env, RADIUS_RESIDENT_AUDIT_PORT: '9230', ...env }, encoding: 'utf8', timeout: 10000,
    })
    assert.equal(result.status, 1)
    assert.match(result.stderr, /Owned resident PID, inspector port and result path required/)
  }
})
