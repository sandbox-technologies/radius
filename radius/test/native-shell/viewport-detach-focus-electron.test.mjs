import assert from 'node:assert/strict'
import process from 'node:process'
import console from 'node:console'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { setTimeout, clearTimeout } from 'node:timers'

test('outgoing native pane detaches without automatic chrome focus, preserving explicit focus and Tab traversal', {
  skip: process.platform !== 'darwin' || !process.env.RADIUS_ELECTRON_EXEC_PATH,
  timeout: 40000,
}, async () => {
  assert(process.env.RADIUS_NODE_HEADERS, 'Set RADIUS_NODE_HEADERS to the selected Electron lane\'s third_party/electron_node/src')
  const dir = process.env.RADIUS_DETACH_FOCUS_RUN_DIR || await mkdtemp(join(tmpdir(), 'radius-detach-focus-'))
  await mkdir(dir, { recursive: true })
  execFileSync('/usr/bin/clang++', ['-std=c++17', '-shared', '-fPIC', '-undefined', 'dynamic_lookup', '-fobjc-arc',
    '-framework', 'AppKit', '-I', process.env.RADIUS_NODE_HEADERS,
    join(import.meta.dirname, 'fixtures/viewport-detach-focus-probe.mm'), '-o', join(dir, 'probe.node')])
  const env = { ...process.env, RADIUS_DETACH_FOCUS_RUN_DIR: dir, ELECTRON_SKIP_ORPHAN_CLEANUP: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(resolve(env.RADIUS_ELECTRON_EXEC_PATH), [join(import.meta.dirname, 'fixtures/viewport-detach-focus-electron.cjs')],
    { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  child.stdout.on('data', chunk => { output += chunk }); child.stderr.on('data', chunk => { output += chunk })
  const timeout = setTimeout(() => child.kill('SIGTERM'), 30000)
  let code
  try { [code] = await once(child, 'exit') } finally { clearTimeout(timeout) }
  await writeFile(join(dir, 'electron.log'), output)
  const result = JSON.parse(await readFile(join(dir, 'result.json'), 'utf8'))
  assert.equal(code, 0, JSON.stringify({ dir, result, output: output.slice(-1200) }))
  assert.equal(result.passed, true)
  assert.equal(result.cases.length, 3)
  console.log(`Detach focus evidence: ${dir}`)
})
