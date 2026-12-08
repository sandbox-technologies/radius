import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocketServer } from 'ws'
const { layouts, validateLayout } = createRequire(import.meta.url)('../../scripts/lib/resident-layout-scenarios.cjs')

const fixture = () => ({ ids: [1,2,3], activeTabId: 2, layout: {
  activeSlotId: 'pair', focusedCellId: 'b', slots: [
    { id: 'pair', root: { kind: 'split', id: 's', axis: 'horizontal', sizes: [.3,.7], children: [
      { kind: 'leaf', id: 'a', tabId: 1 }, { kind: 'leaf', id: 'b', tabId: 2 },
    ] } }, { id: 'other', root: { kind: 'leaf', id: 'c', tabId: 3 } },
  ],
} })

test('resident layout oracle accepts an unequal split and a collapsed single leaf', () => {
  const model = fixture()
  assert.equal(validateLayout(model, [1,2,3]).id, 'pair')
  model.layout.slots[0].root = model.layout.slots[0].root.children[1]
  model.ids = [2,3]
  assert.equal(validateLayout(model, [2,3]).root.kind, 'leaf')
})

test('resident layout oracle rejects missing, duplicate, stale-focus and degenerate split state', () => {
  for (const mutate of [
    m => { m.ids.pop() },
    m => { m.layout.slots[0].root.children[1].tabId = 1 },
    m => { m.layout.slots[0].root.children[1].id = 'a' },
    m => { m.layout.focusedCellId = 'a' },
    m => { m.layout.activeSlotId = 'other' },
    m => { m.layout.slots[0].root.sizes = [.3,.8] },
    m => { m.layout.slots[0].root.sizes = [0,1] },
    m => { m.layout.slots[0].root.sizes = [NaN,.7] },
    m => { m.layout.slots[0].root.children.pop() },
  ]) {
    const model = fixture(); mutate(model)
    assert.throws(() => validateLayout(model, [1,2,3]))
  }
})

test('layout plans cover both axes, both nested sides and four live panes without duplicate joins', () => {
  assert.equal(layouts.length, 5)
  for (const plan of layouts) {
    const joined = new Set([0])
    for (const [anchor, target, direction, size] of plan.joins) {
      assert(joined.has(anchor)); assert(!joined.has(target)); joined.add(target)
      assert(['left','right','up','down'].includes(direction)); assert(size > 0 && size < 1)
    }
    assert.equal(joined.size, plan.panes)
  }
})

test('resident audit CLI keeps a recorded correctness failure as a failing exit status', { timeout: 15000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'radius-layout-cli-'))
  const server = createServer((_request, response) => {
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify([{ webSocketDebuggerUrl: `ws://127.0.0.1:${server.address().port}/owned` }]))
  })
  const sockets = new WebSocketServer({ server })
  sockets.on('connection', socket => socket.on('message', data => {
    const message = JSON.parse(String(data))
    // Test only the CLI report/exit contract; never evaluate this expression.
    assert.equal(message.method, 'Runtime.evaluate')
    assert.match(message.params.expression, /process.pid !==/)
    socket.send(JSON.stringify({ id: message.id, result: { result: { value: { passed: false,
      layoutTransitions: { failures: [{ reason: 'missing survivor focus' }] } } } } }))
  }))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const path = join(dir, 'result.json')
    const child = spawn(process.execPath, [fileURLToPath(new URL('../../scripts/lib/resident-switch-audit.mjs', import.meta.url))], {
      env: { ...process.env, RADIUS_RESIDENT_AUDIT_PID: String(process.pid),
        RADIUS_RESIDENT_AUDIT_PORT: String(server.address().port), RADIUS_RESIDENT_AUDIT_RESULT: path },
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    let stderr = ''
    child.stderr.on('data', data => { stderr += data })
    const [code] = await once(child, 'exit')
    assert.equal(code, 1)
    assert.match(stderr, /Incomplete resident switch audit/)
    const result = JSON.parse(await readFile(path, 'utf8'))
    assert.equal(result.result.result.value.passed, false)
    assert.equal(result.result.result.value.layoutTransitions.failures.length, 1)
  } finally {
    for (const socket of sockets.clients) socket.terminate()
    sockets.close(); server.close()
    await rm(dir, { recursive: true, force: true })
  }
})
