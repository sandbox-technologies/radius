import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { tmpdir } from 'node:os'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import { ReplayStore } from '../../src/main/lib/replay/replay-store'
import * as contracts from '../../src/shared/replay/contracts'
import type { ReplayProxy } from '../../src/main/lib/replay/replay-proxy'

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'radius-lazy-replay-')), calls: string[] = []
  let load: (() => Promise<void>) | undefined, failStart = false, imports = 0
  class Proxy {
    private url: string | null = null
    constructor() { calls.push('construct') }
    getUrl() { return this.url }
    async ensureStarted() { calls.push('start'); if (failStart) throw Error('listen failed'); this.url = 'http://127.0.0.1:9999'; return this.url }
    async stop() { calls.push('stop'); this.url = null }
  }
  const source = readFileSync(new URL('../../src/main/lib/replay/replay-controller.ts', import.meta.url), 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const exports = {} as typeof import('../../src/main/lib/replay/replay-controller')
  vm.runInNewContext(code, { exports, process, console: { warn() {} }, require: (id: string) => {
    if (id === 'electron') return { app: { getPath: () => root } }
    if (id === 'node:fs') return fs
    if (id === 'node:path') return path
    if (id === './replay-store') return { ReplayStore }
    if (id === '@shared/replay/contracts') return contracts
    throw Error('Unexpected boot dependency ' + id)
  } })
  const controller = new exports.ReplayController({ fixturesRoot: root, loadProxy: async () => {
    imports++; await load?.(); return Proxy as unknown as typeof ReplayProxy
  } })
  return { controller, calls, imports: () => imports, load: (value: typeof load) => { load = value },
    failStart: (value: boolean) => { failStart = value }, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

test('off replay status, subscriptions, scenario menus and stop never import the proxy', async () => {
  const f = fixture()
  try {
    const off = f.controller.onStateChanged(() => {})
    assert.equal(f.controller.getStatus().mode, 'off'); assert.equal(f.controller.getStatus().proxyUrl, null)
    assert.equal(f.controller.getBaseUrls(), null); assert.equal(f.controller.isActive(), false)
    assert.deepEqual(f.controller.listScenarios(), [])
    assert.equal((await f.controller.stop()).mode, 'off')
    assert.equal((await f.controller.activate({ mode: 'replay', scenario: 'absent' })).ok, false)
    off(); assert.equal(f.imports(), 0); assert.deepEqual(f.calls, [])
  } finally { f.cleanup() }
})

test('first-use activation is serialized with stop and cannot resurrect a stopped proxy', async () => {
  const f = fixture(); let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  f.load(() => gate)
  try {
    const modes: string[] = []
    f.controller.onStateChanged(status => modes.push(status.mode))
    const active = f.controller.activate({ mode: 'record', scenario: 'one' })
    const stopped = f.controller.stop()
    await Promise.resolve(); assert.equal(f.imports(), 1)
    assert.equal(f.controller.isActive(), false)
    release(); assert.equal((await active).ok, true); assert.equal((await stopped).mode, 'off')
    assert.deepEqual(f.calls, ['construct', 'start', 'stop'])
    assert.deepEqual(modes, ['record', 'off']); assert.equal(f.controller.getBaseUrls(), null)
    assert.equal((await f.controller.activate({ mode: 'replay', scenario: 'one' })).ok, true)
    assert.equal(f.imports(), 1)
    assert.equal(f.controller.getBaseUrls()?.openai, 'http://127.0.0.1:9999/openai/v1')
    await f.controller.stop()
  } finally { release(); f.cleanup() }
})

test('failed first import/listen does not advertise replay and does not poison later commands', async () => {
  const f = fixture()
  try {
    f.load(async () => { throw Error('import failed') })
    const first = await f.controller.activate({ mode: 'record', scenario: 'one' })
    assert.equal(first.ok, false); assert.equal(first.status.mode, 'off'); assert.equal(first.status.proxyUrl, null)
    f.load(undefined); f.failStart(true)
    const second = await f.controller.activate({ mode: 'record', scenario: 'one' })
    assert.equal(second.ok, false); assert.equal(second.status.mode, 'off'); assert.equal(second.status.proxyUrl, null)
    f.failStart(false)
    assert.equal((await f.controller.activate({ mode: 'record', scenario: 'one' })).ok, true)
    assert.equal(f.imports(), 2)
    await f.controller.stop()
  } finally { f.cleanup() }
})
