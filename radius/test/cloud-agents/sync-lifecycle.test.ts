import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import type { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type { CloudPeerPresence } from '@inspector/contracts/cloud-agents'
import type { MinimalWebSocketClient } from '@main/lib/remote-macs/transport.ts'
import type { CloudAgentsClient } from '../../src/main/lib/cloud-agents/client.ts'
import {
  derivePeerKeyFileName,
  NativePeerProjector,
  sendFrameToLocalPeerSocket,
  type OutboundProjectedPeerMessage,
} from '../../src/main/lib/cloud-agents/peer-projector.ts'
import { CloudSyncCoordinator } from '../../src/main/lib/cloud-agents/sync-coordinator.ts'

function scratchDir(t: test.TestContext): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'radius-sync-lifecycle-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function makePeer(sessionId = 'sess-remote-1'): CloudPeerPresence {
  return {
    sessionId,
    machineId: 'vm_test_1',
    machineName: 'Cloud Mac',
    slugName: 'worker-1',
    peerName: 'Cloud Mac/worker-1',
    projectKey: 'github.com/sandbox-technologies/radius',
    cwd: '/Users/test/radius',
    status: 'idle',
    updatedAt: Date.now(),
  }
}

interface MockWebSocketControls {
  client: MinimalWebSocketClient
  closedCount: () => number
  sentPayloads: string[]
  triggerOpen: () => void
  triggerClose: () => void
  triggerError: (err: Error) => void
  triggerMessage: (raw: string) => void
  setSendError: (err: Error | null) => void
}

function createMockWebSocket(): MockWebSocketControls {
  let openHandler: (() => void) | null = null
  let messageHandler: ((data: string) => void) | null = null
  let closeHandler: (() => void) | null = null
  let errorHandler: ((err: Error) => void) | null = null
  let closes = 0
  let sendError: Error | null = null
  const sentPayloads: string[] = []

  const client: MinimalWebSocketClient = {
    send(data: string) {
      if (sendError) throw sendError
      sentPayloads.push(data)
    },
    close() {
      closes += 1
    },
    onOpen(handler) {
      openHandler = handler
    },
    onMessage(handler) {
      messageHandler = handler
    },
    onClose(handler) {
      closeHandler = handler
    },
    onError(handler) {
      errorHandler = handler
    },
  }

  return {
    client,
    closedCount: () => closes,
    sentPayloads,
    triggerOpen: () => openHandler?.(),
    triggerClose: () => closeHandler?.(),
    triggerError: (err) => errorHandler?.(err),
    triggerMessage: (raw) => messageHandler?.(raw),
    setSendError: (err) => { sendError = err },
  }
}

function createStubClient(): CloudAgentsClient {
  return {
    async syncMemory() { throw new Error('unused') },
    async appendTranscriptChunk() { throw new Error('unused') },
    async fetchTranscriptChunks() { throw new Error('unused') },
    async listSessions() { return [] },
    async sendPeerMessage() { return { status: 'queued' } },
    async ackPeerMessage() {},
  } as unknown as CloudAgentsClient
}

async function waitForChildExit(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return
  await Promise.race([
    once(child, 'exit'),
    new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error(`Spawned proxy child (pid=${child.pid ?? 'unknown'}) did not exit`)), 3_000)
    }),
  ])
}

test('NativePeerProjector rejects on startup timeout or spawn error and terminates spawned children', async (t) => {
  const root = scratchDir(t)
  const sessionsDir = path.join(root, 'sessions')
  const socksDir = path.join(root, 'socks')
  mkdirSync(sessionsDir, { recursive: true })
  mkdirSync(socksDir, { recursive: true })

  const spawnedOnTimeout: ChildProcess[] = []
  const timedOutProjector = new NativePeerProjector({
    sessionsDir,
    socksDir,
    startupTimeoutMs: 25,
    spawnProcess: ((_command, _args, options) => {
      const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 10_000)'], options)
      spawnedOnTimeout.push(child)
      return child
    }) as typeof spawn,
    onOutboundMessage: async () => ({ status: 'delivered' }),
  })
  t.after(() => timedOutProjector.close())

  await assert.rejects(
    () => timedOutProjector.reconcile([makePeer('sess-timeout')]),
    /UDS peer proxy startup timed out/,
  )
  assert.equal(spawnedOnTimeout.length, 1)
  await waitForChildExit(spawnedOnTimeout[0]!)
  assert.equal(timedOutProjector.listProjected().length, 0)
  assert.deepEqual(readdirSync(socksDir), [])
  assert.deepEqual(readdirSync(sessionsDir), [])

  const badExecProjector = new NativePeerProjector({
    sessionsDir,
    socksDir,
    nodeExecutable: path.join(root, 'missing-node-executable'),
    startupTimeoutMs: 1_000,
    onOutboundMessage: async () => ({ status: 'delivered' }),
  })
  t.after(() => badExecProjector.close())

  await assert.rejects(() => badExecProjector.reconcile([makePeer('sess-enoent')]))
  assert.equal(badExecProjector.listProjected().length, 0)
  assert.deepEqual(readdirSync(socksDir), [])
})

test('NativePeerProjector.close aborts in-flight proxy startup and terminates the spawned child immediately', async (t) => {
  const root = scratchDir(t)
  const sessionsDir = path.join(root, 'sessions')
  const socksDir = path.join(root, 'socks')
  mkdirSync(sessionsDir, { recursive: true })
  mkdirSync(socksDir, { recursive: true })

  const spawnedOnAbort: ChildProcess[] = []
  let markSpawned!: () => void
  const spawnedPromise = new Promise<void>((resolve) => { markSpawned = resolve })

  const projector = new NativePeerProjector({
    sessionsDir,
    socksDir,
    startupTimeoutMs: 10_000,
    spawnProcess: ((_command, _args, options) => {
      const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 10_000)'], options)
      spawnedOnAbort.push(child)
      markSpawned()
      return child
    }) as typeof spawn,
    onOutboundMessage: async () => ({ status: 'delivered' }),
  })

  const reconcilePromise = projector.reconcile([makePeer('sess-abort')])
  await spawnedPromise
  assert.equal(spawnedOnAbort.length, 1)
  assert.equal(spawnedOnAbort[0]!.exitCode, null)

  const closeStartedAt = Date.now()
  projector.close()
  await reconcilePromise
  await waitForChildExit(spawnedOnAbort[0]!)
  const elapsedMs = Date.now() - closeStartedAt

  assert.ok(elapsedMs < 2_000, `expected immediate shutdown, took ${elapsedMs}ms`)
  assert.equal(projector.listProjected().length, 0)
  assert.deepEqual(readdirSync(socksDir), [])
})

test('sendFrameToLocalPeerSocket returns false immediately when peer socket closes before write callback', async (t) => {
  const root = scratchDir(t)
  const sessionsDir = path.join(root, 'sessions')
  mkdirSync(sessionsDir, { recursive: true })
  const socketPath = path.join(root, '1234.sock')
  const keyFile = path.join(sessionsDir, derivePeerKeyFileName(1234, socketPath))
  writeFileSync(keyFile, JSON.stringify({ peerToken: 'test-token' }), 'utf8')

  const fakeConn = new EventEmitter() as ReturnType<typeof createConnection>
  let destroyed = false
  fakeConn.write = ((_chunk: unknown, cb?: unknown) => {
    if (typeof cb === 'function') {
      queueMicrotask(() => fakeConn.emit('close'))
    }
    return true
  }) as typeof fakeConn.write
  fakeConn.end = (() => fakeConn) as typeof fakeConn.end
  fakeConn.destroy = (() => {
    destroyed = true
    return fakeConn
  }) as typeof fakeConn.destroy

  const startedAt = Date.now()
  const ok = await sendFrameToLocalPeerSocket({
    sessionsDir,
    socketPath,
    targetPid: 1234,
    frame: { type: 'control', action: 'peer_message_status', orig_msg_id: 'm1', status: 'delivered' },
    connectSocket: (() => {
      queueMicrotask(() => fakeConn.emit('connect'))
      return fakeConn
    }) as typeof createConnection,
  })
  const elapsedMs = Date.now() - startedAt

  assert.equal(ok, false)
  assert.equal(destroyed, false)
  assert.ok(elapsedMs < 1_000, `expected fast close handling, took ${elapsedMs}ms`)
})

test('CloudSyncCoordinator.connectPeerMesh aborts on close, rejects pre-open close, and enforces handshake timeout', async (t) => {
  const root = scratchDir(t)

  // 1. close() while token fetch is in flight prevents opening a WebSocket.
  let resolveToken!: (token: string | null) => void
  let wsConnectCalls = 0
  const coordDuringToken = new CloudSyncCoordinator({
    client: createStubClient(),
    machineId: 'm_token',
    sessionsDir: path.join(root, 's1'),
    socksDir: path.join(root, 'k1'),
    claudeHome: path.join(root, 'c1'),
  })
  const tokenConnectPromise = coordDuringToken.connectPeerMesh({
    relayWsUrl: 'wss://relay.example.com',
    getAccessToken: () => new Promise<string | null>((resolve) => { resolveToken = resolve }),
    connectWebSocket: () => {
      wsConnectCalls += 1
      return createMockWebSocket().client
    },
  })
  coordDuringToken.close()
  resolveToken('tok-1')
  await tokenConnectPromise
  assert.equal(wsConnectCalls, 0)

  // 2. close() while WebSocket handshake is pending closes the pending socket immediately.
  const mockPending = createMockWebSocket()
  const coordDuringHandshake = new CloudSyncCoordinator({
    client: createStubClient(),
    machineId: 'm_hs',
    sessionsDir: path.join(root, 's2'),
    socksDir: path.join(root, 'k2'),
    claudeHome: path.join(root, 'c2'),
    peerConnectTimeoutMs: 10_000,
  })
  const hsStartedAt = Date.now()
  const hsPromise = coordDuringHandshake.connectPeerMesh({
    relayWsUrl: 'wss://relay.example.com',
    getAccessToken: async () => 'tok-2',
    connectWebSocket: () => mockPending.client,
  })
  await new Promise((r) => setTimeout(r, 10))
  coordDuringHandshake.close()
  await hsPromise
  assert.ok(Date.now() - hsStartedAt < 1_000)
  assert.ok(mockPending.closedCount() >= 1)

  // 3. Premature WebSocket close before onOpen rejects promptly.
  const mockPreClose = createMockWebSocket()
  const coordPreClose = new CloudSyncCoordinator({
    client: createStubClient(),
    machineId: 'm_preclose',
    sessionsDir: path.join(root, 's3'),
    socksDir: path.join(root, 'k3'),
    claudeHome: path.join(root, 'c3'),
    peerConnectTimeoutMs: 5_000,
  })
  t.after(() => coordPreClose.close())
  const preClosePromise = coordPreClose.connectPeerMesh({
    relayWsUrl: 'wss://relay.example.com',
    getAccessToken: async () => 'tok-3',
    connectWebSocket: () => mockPreClose.client,
  })
  await new Promise((r) => setTimeout(r, 10))
  mockPreClose.triggerClose()
  await assert.rejects(() => preClosePromise, /closed before opening/)

  // 4. Stalled WebSocket handshake hits bounded timeout and closes socket.
  const mockStall = createMockWebSocket()
  const coordTimeout = new CloudSyncCoordinator({
    client: createStubClient(),
    machineId: 'm_timeout',
    sessionsDir: path.join(root, 's4'),
    socksDir: path.join(root, 'k4'),
    claudeHome: path.join(root, 'c4'),
    peerConnectTimeoutMs: 25,
  })
  t.after(() => coordTimeout.close())
  await assert.rejects(
    () => coordTimeout.connectPeerMesh({
      relayWsUrl: 'wss://relay.example.com',
      getAccessToken: async () => 'tok-4',
      connectWebSocket: () => mockStall.client,
    }),
    /handshake timed out/,
  )
  assert.ok(mockStall.closedCount() >= 1)
})

test('CloudSyncCoordinator settles pending outbound ACKs cleanly on disconnect, send error, and close', async (t) => {
  const root = scratchDir(t)
  const mockWs = createMockWebSocket()
  const coordinator = new CloudSyncCoordinator({
    client: createStubClient(),
    machineId: 'm_acks',
    sessionsDir: path.join(root, 's5'),
    socksDir: path.join(root, 'k5'),
    claudeHome: path.join(root, 'c5'),
  })

  const connectPromise = coordinator.connectPeerMesh({
    relayWsUrl: 'wss://relay.example.com',
    getAccessToken: async () => 'tok-acks',
    connectWebSocket: () => mockWs.client,
  })
  await new Promise((r) => setTimeout(r, 10))
  mockWs.triggerOpen()
  await connectPromise

  const sendOutbound = (coordinator as unknown as {
    handleOutboundPeerMessage: (
      msg: OutboundProjectedPeerMessage,
    ) => Promise<{ status: 'delivered' | 'queued' | 'failed'; error?: string }>
  }).handleOutboundPeerMessage.bind(coordinator)

  // 1. Synchronous ws.send error settles ACK immediately instead of leaking 5s timer.
  mockWs.setSendError(new Error('send boom'))
  const sendErrRes = await sendOutbound({
    toSessionId: 'peer-1',
    toName: 'Cloud Mac/p1',
    fromAddress: '',
    msgId: 'ack-err-1',
    body: 'hello',
  })
  assert.deepEqual(sendErrRes, { status: 'failed', error: 'send boom' })
  mockWs.setSendError(null)

  // 2. Socket disconnect settles pending ACK cleanly with 'disconnected'.
  const disconnectAckPromise = sendOutbound({
    toSessionId: 'peer-1',
    toName: 'Cloud Mac/p1',
    fromAddress: '',
    msgId: 'ack-disc-1',
    body: 'hello 2',
  })
  mockWs.triggerClose()
  assert.deepEqual(await disconnectAckPromise, { status: 'failed', error: 'Cloud Peer Mesh disconnected' })

  // Reconnect and verify close() settles pending ACK immediately and preserves ack delivery otherwise.
  const mockWs2 = createMockWebSocket()
  const reconnectPromise = coordinator.connectPeerMesh({
    relayWsUrl: 'wss://relay.example.com',
    getAccessToken: async () => 'tok-acks-2',
    connectWebSocket: () => mockWs2.client,
  })
  await new Promise((r) => setTimeout(r, 10))
  mockWs2.triggerOpen()
  await reconnectPromise

  const closeAckPromise = sendOutbound({
    toSessionId: 'peer-1',
    toName: 'Cloud Mac/p1',
    fromAddress: '',
    msgId: 'ack-close-1',
    body: 'hello 3',
  })
  const closedAt = Date.now()
  coordinator.close()
  const closeRes = await closeAckPromise
  assert.ok(Date.now() - closedAt < 1_000)
  assert.deepEqual(closeRes, { status: 'failed', error: 'CloudSyncCoordinator closed' })
  assert.ok(mockWs2.closedCount() >= 1)
})
