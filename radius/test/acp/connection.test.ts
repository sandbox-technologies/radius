import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import test from 'node:test'
import { acpRequestError } from '../../src/main/lib/agent-runtime/acp-login.ts'
import { connectAcp } from '../../src/main/lib/acp/connection.ts'

function connect(source: string) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { createInterface } from 'node:readline'
    const send = (packet) => console.log(JSON.stringify({ jsonrpc: '2.0', ...packet }))
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method, result } = JSON.parse(line)
      ${source}
    }
  `], { stdio: ['pipe', 'pipe', 'pipe'] })
  const exited = once(child, 'close').then(([code]): never => { throw new Error(`Agent exited (${code}).`) })
  return { child, exited, acp: connectAcp(child, { label: 'Agent', exited }) }
}

test('an agent that dies mid-request reports its exit, not a closed connection', { timeout: 10_000 }, async () => {
  const { acp } = connect('process.exit(3)')
  await assert.rejects(acp.newSession({ cwd: '/', mcpServers: [] }), /Agent exited \(3\)/)
})

test('an agent error keeps its code, and another protocol version is refused', { timeout: 10_000 }, async (t) => {
  const { acp, child } = connect(`
    if (method === 'initialize') send({ id, result: { protocolVersion: 99 } })
    else send({ id, error: { code: -32602, message: 'No such session' } })
  `)
  t.after(() => child.kill())
  await assert.rejects(acp.initialize(), /Unsupported Agent protocol version/)
  await assert.rejects(acp.loadSession({ cwd: '/', mcpServers: [], sessionId: 'x' }),
    error => acpRequestError(error)?.code === -32602)
})

test('a permission request nobody handles is cancelled', { timeout: 10_000 }, async (t) => {
  const { acp, child } = connect(`
    if (method === 'session/prompt') {
      globalThis.prompt = id
      send({ id: 9, method: 'session/request_permission', params: { sessionId: 's', toolCall: { toolCallId: 'c' },
        options: [{ optionId: 'allow', kind: 'allow_once', name: 'Allow' }] } })
    } else if (id === 9) send({ id: globalThis.prompt, result: { stopReason: result.outcome.outcome === 'cancelled' ? 'cancelled' : 'end_turn' } })
  `)
  t.after(() => child.kill())
  assert.equal((await acp.prompt({ sessionId: 's', prompt: [] })).stopReason, 'cancelled')
})
