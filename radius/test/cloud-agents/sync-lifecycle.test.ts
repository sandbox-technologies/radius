import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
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

test('NativePeerProjector rejects on startup timeout or spawn error and leaves no leaked proxy state', async (t) => {
  const root = scratchDir(t)
  const sessionsDir = path.join(root, 'sessions')
  const socksDir = path.join(root, 'socks')
  mkdirSync(sessionsDir, { recursive: true })
  mkdirSync(socksDir, { recursive: true })

  const timedOutProjector = new NativePeerProjector({
    sessionsDir,
    socksDir,
    startupTimeoutMs: 1,
    onOutboundMessage: async () => ({ status: 'delivered' }),
  })
  t.after(() => timedOutProjector.close())

  await assert.rejects(
    () => timedOutProjector.reconcile([makePeer('sess-timeout')]),
    /UDS peer proxy startup timed out|exited early/,
  )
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

test('NativePeerProjector.close aborts in-flight proxy startup without waiting for startupTimeoutMs', async (t) => {
  const root = scratchDir(t)
  const sessionsDir = path.join(root, 'sessions')
  const socksDir = path.join(root, 'socks')
  mkdirSync(sessionsDir, { recursive: true })
  mkdirSync(socksDir, { recursive: true })

  const projector = new NativePeerProjector({
    sessionsDir,
    socksDir,
    startupTimeoutMs: 10_000,
    onOutboundMessage: async () => ({ status: 'delivered' }),
  })

  const reconcilePromise = projector.reconcile([makePeer('sess-abort')])
  await new Promise((r) => setTimeout(r, 2))
  const closeStartedAt = Date.now()
  projector.close()
  await reconcilePromise
  const elapsedMs = Date.now() - closeStartedAt

  assert.ok(elapsedMs < 2_000, `expected immediate shutdown, took ${elapsedMs}ms`)
  assert.equal(projector.listProjected().length, 0)
  assert.deepEqual(readdirSync(socksDir), [])
})

test('sendFrameToLocalPeerSocket returns false immediately when peer socket closes before write completes', async (t) => {
  const root = scratchDir(t)
  const sessionsDir = path.join(root, 'sessions')
  mkdirSync(sessionsDir, { recursive: true })
  const socketPath = process.platform === 'win32'
    ? `\\\\.\\pipe\\radius-peer-close-${randomBytes(6).toString('hex')}`
    : path.join(root, '1234.sock')
  const keyFile = path.join(sessionsDir, derivePeerKeyFileName(1234, socketPath))
  writeFileSync(keyFile, JSON.stringify({ peerToken: 'test-token' }), 'utf8')

  const server = createServer((conn) => {
    conn.destroy()
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(socketPath, resolve)
  })
  t.after(() => server.close())

  const startedAt = Date.now()
  const ok = await sendFrameToLocalPeerSocket({
    sessionsDir,
    socketPath,
    targetPid: 1234,
    frame: { type: 'control', action: 'peer_message_status', orig_msg_id: 'm1', status: 'delivered' },
  })
  const elapsedMs = Date.now() - startedAt

  assert.equal(ok, false)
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
