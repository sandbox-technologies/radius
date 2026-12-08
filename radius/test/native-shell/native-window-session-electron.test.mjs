import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { setTimeout, clearTimeout } from 'node:timers'
import test from 'node:test'

test('native window session creates, activates, and closes real tabs without loading React', {
  skip: !process.env.RADIUS_ELECTRON_EXEC_PATH,
  timeout: 30_000,
}, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'radius-window-session-'))
  const env = { ...process.env, RADIUS_WINDOW_SESSION_TEST_PROFILE: profile }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(resolve(env.RADIUS_ELECTRON_EXEC_PATH), [
    join(import.meta.dirname, 'fixtures/native-window-session-electron.cjs'),
  ], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  child.stdout.on('data', chunk => { output += chunk })
  child.stderr.on('data', chunk => { output += chunk })
  const watchdog = setTimeout(() => child.kill('SIGKILL'), 25_000)
  try {
    const code = await new Promise((resolveExit, reject) => {
      child.once('error', reject)
      child.once('exit', resolveExit)
    })
    assert.equal(code, 0, output.slice(-6000))
    assert.match(output, /NATIVE_WINDOW_SESSION_RESULT=/)
  } finally {
    clearTimeout(watchdog)
    await rm(profile, { recursive: true, force: true })
  }
})
