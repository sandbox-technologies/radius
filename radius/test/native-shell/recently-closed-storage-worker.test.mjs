import assert from 'node:assert/strict'
import { once } from 'node:events'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtemp, mkdir, cp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import test from 'node:test'
import { Worker } from 'node:worker_threads'
import { URL } from 'node:url'
import process from 'node:process'
import { setTimeout, clearTimeout } from 'node:timers'

// Executes the shipped worker/chunks after electron-vite build. No production
// profile, native Session, test-only worker branch or alternate backend.
test('shipped undo worker orders atomic batches, drains shutdown, survives restart, and does not block parent input', { timeout: 30000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'radius-undo-worker-'))
  let worker
  t.after(async () => { await worker?.terminate(); await rm(root, { recursive: true, force: true }) })
  function start() {
    worker = new Worker(new URL('../../out/main/recently-closed-worker.js', import.meta.url), { execArgv: [] })
    let id = 0
    const pending = new Map()
    worker.on('message', reply => {
      const request = pending.get(reply.id)
      if (!request) return
      pending.delete(reply.id); clearTimeout(request.timer)
      if (reply.ok) request.resolve(reply.value)
      else request.reject(Error(reply.error))
    })
    const fail = error => {
      for (const request of pending.values()) { clearTimeout(request.timer); request.reject(error) }
      pending.clear()
    }
    worker.on('error', fail)
    worker.on('exit', () => { if (pending.size) fail(Error('Undo worker exited with requests pending')) })
    return (method, ...args) => new Promise((resolve, reject) => {
      const next = ++id
      const timer = setTimeout(() => { pending.delete(next); reject(Error('Undo worker timed out: ' + method)) }, 10000)
      pending.set(next, { resolve, reject, timer })
      worker.postMessage({ id: next, method, args })
    })
  }
  const capture = JSON.stringify({ schemaVersion: 1, window: { tabs: [{ id: 'native-1', url: 'https://undo.test' }], groups: [] } })
  const record = (id, closedAt) => ({ type: 'tab', entry: { id, closedAt, url: 'https://undo.test/' + id, nativeSessionJSON: capture } })
  const profile = join(root, 'profile'), other = join(root, 'other')
  let call = start()
  const write = call('record', profile, [record('first', 1), record('second', 2)])
  const read = call('lookup', profile)
  await write
  assert.equal((await read).id, 'second')
  assert.equal((await call('lookup', profile, { id: 'first', type: 'tab' })).entry.nativeSessionJSON, capture)
  assert.equal('nativeSessionJSON' in (await call('list', profile)).tabs[0], false)
  await assert.rejects(call('record', profile, [record('duplicate', 3), record('duplicate', 3)]), /duplicate/)
  assert.equal((await call('lookup', profile)).id, 'second', 'A failed operation does not poison the worker')
  const windowProfile = join(root, 'window-profile')
  const closedWindow = {
    id: 'closed-window', closedAt: 3,
    window: {
      id: 'window-1', updatedAt: 2, activeTabId: 'saved', groups: [],
      tabs: [{ id: 'saved', url: 'https://undo.test/saved' }],
    },
  }
  await call('record', windowProfile, [{ type: 'window', entry: closedWindow }])
  const last = call('record', other, [record('other-profile', 4)])
  let exit = once(worker, 'exit')
  await call('close')
  await last
  assert.equal((await exit)[0], 0)
  assert.equal(JSON.parse(await readFile(join(other, 'browser-shell/recently-closed-tabs.json'), 'utf8')).tabs[0].id, 'other-profile')

  call = start()
  assert.deepEqual((await call('lookup', windowProfile)).entry, closedWindow)
  assert.equal((await call('lookup', profile)).entry.nativeSessionJSON, capture)
  assert.equal((await call('lookup', other)).id, 'other-profile')
  await call('remove', profile, { id: 'second', type: 'tab' })
  assert.equal((await call('lookup', profile)).id, 'first')
  if (process.platform !== 'win32') {
    // A FIFO makes real worker fs.readFileSync wait for EOF. The parent's
    // timer must be able to deliver those bytes; synchronous main-thread
    // hydration would deadlock. No timing threshold or synthetic worker delay.
    const blocked = join(root, 'blocked'), dir = join(blocked, 'browser-shell')
    await mkdir(dir, { recursive: true })
    const fifo = join(dir, 'recently-closed-tabs.json')
    execFileSync('mkfifo', [fifo])
    const pending = call('list', blocked)
    let timerRan = false
    const release = new Promise((resolve, reject) => setTimeout(() => {
      timerRan = true
      writeFile(fifo, JSON.stringify({ version: 1, tabs: [record('fifo', 1).entry], tabGroups: [], windows: [] })).then(resolve, reject)
    }, 100))
    assert.equal((await pending).tabs[0].id, 'fifo')
    await release
    assert.equal(timerRan, true)
  }
  exit = once(worker, 'exit')
  await call('close')
  assert.equal((await exit)[0], 0)
})

test('shipped undo worker loads from ASAR and retains native Electron ledger compatibility', {
  skip: !process.env.RADIUS_ELECTRON_EXEC_PATH, timeout: 30000,
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'radius-undo-asar-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const input = join(dir, 'input')
  await mkdir(input)
  await cp(resolve(import.meta.dirname, '../../out/main'), join(input, 'out/main'), { recursive: true })
  await writeFile(join(input, 'package.json'), JSON.stringify({ type: 'module' }))
  const require = createRequire(import.meta.url)
  // Resolve through its actual dependency owner; pnpm need not hoist ASAR
  // beside electron-builder itself.
  const builderRequire = createRequire(await realpath(require.resolve('electron-builder/package.json')))
  const asar = createRequire(builderRequire.resolve('app-builder-lib/package.json'))('@electron/asar')
  await asar.createPackage(input, join(dir, 'app.asar'))
  const env = { ...process.env, RADIUS_UNDO_ASAR_TEST_ROOT: dir }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(env.RADIUS_ELECTRON_EXEC_PATH,
    [join(import.meta.dirname, 'fixtures/recently-closed-storage-asar-electron.mjs'), '--use-mock-keychain'],
    { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  child.stdout.on('data', data => { output += data })
  child.stderr.on('data', data => { output += data })
  const timer = setTimeout(() => child.kill('SIGKILL'), 20000)
  try {
    const exit = await new Promise((resolve, reject) => {
      child.once('exit', (code, signal) => resolve({ code, signal }))
      child.once('error', reject)
    })
    assert.deepEqual(exit, { code: 0, signal: null }, output)
    assert.match(output, /UNDO_ASAR_NATIVE_COMPATIBILITY_PASSED/)
  } finally { clearTimeout(timer); if (child.exitCode === null) child.kill('SIGKILL') }
})
