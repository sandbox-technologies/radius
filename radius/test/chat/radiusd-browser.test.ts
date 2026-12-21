import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, createConnection, type Socket } from 'node:net'
import test from 'node:test'
import { acceptBrowserReply, bindDesktop, browserRpc, detachDesktop } from '../../src/main/radiusd/host.ts'
import { receive, send, type Request, type Response } from '../../src/main/radiusd/protocol.ts'
import { browserHarnessRpcRequest } from '../../src/main/lib/browser-use/rpc.ts'

test('a worker keeps its browser RPC endpoint while desktop capabilities detach and return', async t => {
  const server = createServer(socket => {
    bindDesktop(socket)
    socket.on('close', () => detachDesktop(socket))
    receive<Request>(socket, reply => {
      if (reply.op === 'browserReply') acceptBrowserReply(socket, reply)
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const sockets: Socket[] = []
  t.after(() => {
    for (const socket of sockets) socket.destroy()
    server.close()
    browserRpc.close()
  })
  const endpoint = await browserRpc.ensureStarted()
  let attempts = 0
  async function connect(name: string) {
    const socket = createConnection((address as { port: number }).port, '127.0.0.1')
    sockets.push(socket)
    receive<Response>(socket, request => {
      if (!('browser' in request)) return
      attempts++
      if (request.browser.method === 'disconnect') socket.destroy()
      else send(socket, { op: 'browserReply', id: request.id, value: name })
    })
    await once(socket, 'connect')
  }
  const run = (method = 'browser_observe') => browserHarnessRpcRequest(endpoint, method, {}, null)
  await connect('first')
  assert.equal(await run(), 'first')
  await assert.rejects(run('disconnect'), /Browser unavailable/)
  await assert.rejects(run(), /Browser unavailable/)
  await connect('second')
  assert.equal(await run(), 'second')
  assert.equal(attempts, 3)
})
