import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { setTimeout, clearTimeout } from 'node:timers'
import { log } from 'node:console'
import test from 'node:test'
import ts from 'typescript'

test('native split focus and close agree on real Chromium pages in both orientations', {
  skip: process.platform !== 'darwin' || !process.env.RADIUS_ELECTRON_EXEC_PATH,
  timeout: 45_000,
}, async () => {
  const radius = resolve(import.meta.dirname, '../..')
  const runDir = process.env.RADIUS_VIEWPORT_FOCUS_RUN_DIR
    ? resolve(process.env.RADIUS_VIEWPORT_FOCUS_RUN_DIR)
    : await mkdtemp(join(tmpdir(), 'radius-native-viewport-focus-'))
  await mkdir(runDir, { recursive: true })
  for (const [source, output] of [
    ['src/shared/tabs/native-active-close.ts', 'close-target.cjs'],
  ]) {
    const compiled = ts.transpileModule(await readFile(join(radius, source), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    })
    await writeFile(join(runDir, output), compiled.outputText)
  }
  const env = { ...process.env, RADIUS_VIEWPORT_FOCUS_RUN_DIR: runDir }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(resolve(env.RADIUS_ELECTRON_EXEC_PATH), [
    join(import.meta.dirname, 'fixtures/native-viewport-focus-electron.cjs'),
  ], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  child.stdout.on('data', (chunk) => { output += chunk })
  child.stderr.on('data', (chunk) => { output += chunk })
  const timeout = setTimeout(() => child.kill('SIGTERM'), 35_000)
  let code
  try {
    code = await new Promise((resolveExit, reject) => {
      child.once('error', reject)
      child.once('exit', (status) => resolveExit(status))
    })
  } finally { clearTimeout(timeout) }
  await writeFile(join(runDir, 'electron.log'), output)
  assert.equal(code, 0, `Electron failed; evidence: ${runDir}\n${output.slice(-2500)}`)
  const result = JSON.parse(await readFile(join(runDir, 'result.json'), 'utf8'))
  assert.equal(result.passed, true, JSON.stringify(result))
  assert.equal(result.cases.length, 4)
  assert.equal(result.cases.reduce((count, entry) => count + entry.stages.length, 0), 48)
  log(`Native focus/close evidence: ${runDir}`)
})
