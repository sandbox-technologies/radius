import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import test from 'node:test'

test('an idle real renderer pauses deterministically and recovers after failure', {
  skip: process.platform !== 'darwin' || !process.env.RADIUS_ELECTRON_EXEC_PATH, timeout: 20000,
}, async t => {
  const profile = await mkdtemp(join(tmpdir(), 'radius-paused-renderer-'))
  const env = { ...process.env, RADIUS_PAUSE_TEST_PROFILE: profile }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_EARLY_REGISTER_SCHEMES
  const child = spawn(env.RADIUS_ELECTRON_EXEC_PATH,
    [join(import.meta.dirname, 'fixtures/paused-renderer-electron.cjs'), '--use-mock-keychain'],
    { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  child.stdout.on('data', value => { output += value })
  child.stderr.on('data', value => { output += value })
  const timer = setTimeout(() => child.kill('SIGKILL'), 15000)
  try {
    const code = await new Promise((resolve, reject) => { child.once('exit', resolve); child.once('error', reject) })
    assert.equal(code, 0, output)
    const report = JSON.parse(output.split('\n').find(line => line.startsWith('{"pausedRenderer":')))
    const { oldPauseObserved, ...acceptance } = report
    assert.equal(typeof oldPauseObserved, 'boolean')
    assert.deepEqual(acceptance, { pausedRenderer: true, operations: 20, hidden: true, recovered: true })
    t.diagnostic(JSON.stringify(report))
  } finally { clearTimeout(timer); await rm(profile, { recursive: true, force: true }) }
})
