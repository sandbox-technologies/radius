import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import { BrowserHarnessRpcServer } from '../../src/main/features/browser-harness/rpc/browser-harness-rpc-core'

test('cold RPC boundary defers imports, retries failure and shares concurrent server startup', async () => {
  const server = new BrowserHarnessRpcServer(async payload => ({ method: payload.method }))
  const source = readFileSync(new URL('../../src/main/features/browser-harness/rpc/browser-harness-runtime.ts', import.meta.url), 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText
  let imports = 0
  const exports: { ensureBrowserHarnessRpcStarted?: () => Promise<{ url: string; token: string }> } = {}
  vm.runInNewContext(code, { exports, require(name: string) {
    assert.equal(name, './browser-harness-rpc-server')
    if (++imports === 1) throw Error('test import failure')
    return { browserHarnessRpcServer: server }
  } })
  assert.equal(imports, 0)
  const start = exports.ensureBrowserHarnessRpcStarted!
  try {
    await assert.rejects(start(), /test import failure/)
    const [first, second] = await Promise.all([start(), start()])
    assert.equal(first, second)
    assert.equal(await start(), first)
    const denied = await fetch(first.url, { method: 'POST', body: '{}' })
    assert.equal(denied.status, 401)
    const accepted = await fetch(first.url, { method: 'POST',
      headers: { authorization: `Bearer ${first.token}` },
      body: JSON.stringify({ id: 'first-use', method: 'test' }) })
    assert.deepEqual(await accepted.json(), { jsonrpc: '2.0', id: 'first-use', result: { method: 'test' } })
  } finally { server.close() }
})
