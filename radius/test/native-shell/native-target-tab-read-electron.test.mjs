import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { log } from 'node:console'
import { setTimeout, clearTimeout } from 'node:timers'
import test from 'node:test'

test('target tab reads preserve complete fields, native indices, lazy state and split ownership', {
  skip: !process.env.RADIUS_ELECTRON_EXEC_PATH, timeout: 60000,
}, async () => {
  const dir = process.env.RADIUS_TARGET_TAB_READ_RUN_DIR || await mkdtemp(join(tmpdir(), 'radius-target-tab-read-'))
  await mkdir(dir, { recursive: true })
  const env = { ...process.env, RADIUS_TARGET_TAB_READ_RUN_DIR: dir, ELECTRON_SKIP_ORPHAN_CLEANUP: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(env.RADIUS_ELECTRON_EXEC_PATH, [join(import.meta.dirname, 'fixtures/native-target-tab-read-electron.cjs')],
    { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  child.stdout.on('data', chunk => { output += chunk }); child.stderr.on('data', chunk => { output += chunk })
  const timer = setTimeout(() => child.kill('SIGKILL'), 55000)
  let code
  try { [code] = await once(child, 'exit') } finally { clearTimeout(timer) }
  await writeFile(join(dir, 'electron.log'), output)
  const result = JSON.parse(await readFile(join(dir, 'result.json'), 'utf8'))
  assert.equal(code, 0, JSON.stringify({ dir, result, output: output.slice(-1200) }))
  assert(result.passed); assert.equal(result.cases.length, 3)
  log(`Target read evidence: ${dir}`)
})
