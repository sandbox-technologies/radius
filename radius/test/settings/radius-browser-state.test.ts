import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import { ensureRadiusBrowserDir } from '../../src/main/lib/persistence/radius-browser-state'

const source = readFileSync(new URL('../../src/main/lib/persistence/radius-browser-state.ts', import.meta.url), 'utf8')
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText

test('existing private directories avoid metadata writes without caching permissions', () => {
  let mode = 0o40700, exists = true, chmods = 0, mkdirs = 0, reads = 0
  let failStat = false, failChmod = false, failMkdir = false
  const exports = {} as typeof import('../../src/main/lib/persistence/radius-browser-state')
  vm.runInNewContext(code, { exports, process, require: (name: string) => {
    if (name === 'node:fs') return {
      existsSync: () => exists,
      statSync: () => { reads++; if (failStat) throw Error('stat unavailable'); return { mode } },
      mkdirSync: () => { mkdirs++; if (failMkdir) throw Error('mkdir failed'); exists = true; mode = 0o40700 },
      chmodSync: (_path: string, value: number) => { chmods++; if (failChmod) throw Error('chmod unsupported'); mode = 0o40000 | value },
    }
    if (name === 'node:os') return { homedir: () => '/home/test' }
    if (name === 'node:path') return { default: { join } }
    throw Error('Unexpected dependency: ' + name)
  } })
  for (let i = 0; i < 100; i++) assert.equal(exports.ensureRadiusBrowserDir('/private'), '/private')
  assert.equal(reads, 100); assert.equal(chmods, 0)
  mode = 0o41755
  exports.ensureRadiusBrowserDir('/private')
  assert.equal(chmods, 1); assert.equal(mode & 0o7777, 0o700)
  exports.ensureRadiusBrowserDir('/private'); assert.equal(chmods, 1)
  exists = false
  exports.ensureRadiusBrowserDir('/private')
  assert.equal(mkdirs, 1); assert.equal(mode & 0o7777, 0o700)
  failStat = true
  exports.ensureRadiusBrowserDir('/private')
  assert.equal(chmods, 2, 'unavailable stat retains best-effort repair')
  failChmod = true
  assert.doesNotThrow(() => exports.ensureRadiusBrowserDir('/private'))
  exists = false; failMkdir = true
  assert.throws(() => exports.ensureRadiusBrowserDir('/private'), /mkdir failed/)
})

test('creates, repairs and recreates the real private directory', t => {
  const root = mkdtempSync(join(tmpdir(), 'radius-home-mode-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const home = join(root, 'nested', 'home')
  for (const change of [() => {}, () => chmodSync(home, 0o755), () => rmSync(home, { recursive: true })]) {
    change()
    assert.equal(ensureRadiusBrowserDir(home), home)
    if (process.platform !== 'win32') assert.equal(statSync(home).mode & 0o7777, 0o700)
  }
})
