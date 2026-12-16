import assert from 'node:assert/strict'
import test from 'node:test'

import {
  createCloudRelayHostTransport,
  createSshHostTransport,
  type MinimalWebSocketClient,
} from '@main/lib/remote-macs/transport.ts'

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

test('createCloudRelayHostTransport aborts in-flight connections cleanly on close, premature close, and handshake timeout', async () => {
  // 1. close() while wakeCloudVm is pending prevents token fetch or WebSocket open.
  let resolveWake!: () => void
  let tokenCalls = 0
  let wsCalls = 0
  const transportDuringWake = createCloudRelayHostTransport({
    vmId: 'vm_wake',
    name: 'Cloud Mac',
    relayWsUrl: 'wss://relay.example.com',
    controlPlaneClient: {
      wakeCloudVm: () => new Promise((resolve) => {
        resolveWake = () => resolve({
          version: 1,
          egressBaseUrl: '',
          relayWsUrl: '',
          devices: [],
          machines: [],
          credentials: [],
          vms: [],
          audit: [],
        })
      }),
    },
    getWorkOSAccessToken: async () => {
      tokenCalls += 1
      return 'tok-wake'
    },
    connectWebSocket: () => {
      wsCalls += 1
      return createMockWebSocket().client
    },
  })
  const wakeHealth = transportDuringWake.health!()
  await new Promise((r) => setTimeout(r, 5))
  transportDuringWake.close()
  resolveWake()
  await assert.rejects(() => wakeHealth, /transport closed/)
  assert.equal(tokenCalls, 0)
  assert.equal(wsCalls, 0)

  // 2. close() during pending WebSocket handshake closes pending socket immediately.
  const mockPending = createMockWebSocket()
  const transportDuringHs = createCloudRelayHostTransport({
    vmId: 'vm_hs',
    name: 'Cloud Mac',
    relayWsUrl: 'wss://relay.example.com',
    getWorkOSAccessToken: async () => 'tok-hs',
    connectWebSocket: () => mockPending.client,
    connectTimeoutMs: 10_000,
  })
  const hsStartedAt = Date.now()
  const hsPromise = transportDuringHs.health!()
  await new Promise((r) => setTimeout(r, 10))
  transportDuringHs.close()
  await assert.rejects(() => hsPromise, /transport closed/)
  assert.ok(Date.now() - hsStartedAt < 1_000)
  assert.ok(mockPending.closedCount() >= 1)

  // 3. Premature WebSocket close before onOpen rejects promptly.
  const mockPreClose = createMockWebSocket()
  const transportPreClose = createCloudRelayHostTransport({
    vmId: 'vm_preclose',
    name: 'Cloud Mac',
    relayWsUrl: 'wss://relay.example.com',
    getWorkOSAccessToken: async () => 'tok-preclose',
    connectWebSocket: () => mockPreClose.client,
    connectTimeoutMs: 10_000,
  })
  const preClosePromise = transportPreClose.health!()
  await new Promise((r) => setTimeout(r, 10))
  mockPreClose.triggerClose()
  await assert.rejects(() => preClosePromise, /closed before opening/)
  transportPreClose.close()

  // 4. Stalled WebSocket handshake enforces connectTimeoutMs and closes socket.
  const mockTimeout = createMockWebSocket()
  const transportTimeout = createCloudRelayHostTransport({
    vmId: 'vm_timeout',
    name: 'Cloud Mac',
    relayWsUrl: 'wss://relay.example.com',
    getWorkOSAccessToken: async () => 'tok-timeout',
    connectWebSocket: () => mockTimeout.client,
    connectTimeoutMs: 25,
  })
  await assert.rejects(() => transportTimeout.health!(), /handshake timed out/)
  assert.ok(mockTimeout.closedCount() >= 1)
  transportTimeout.close()
})

test('createCloudRelayHostTransport bounds RPC timeouts, handles send errors, and rejects active waiters on close', async () => {
  // 1. Synchronous ws.send error during sendRpc rejects immediately and does not hang.
  const mockSendErr = createMockWebSocket()
  const transportSendErr = createCloudRelayHostTransport({
    vmId: 'vm_send_err',
    name: 'Cloud Mac',
    relayWsUrl: 'wss://relay.example.com',
    getWorkOSAccessToken: async () => 'tok-send-err',
    connectWebSocket: () => mockSendErr.client,
    rpcTimeoutMs: 5_000,
  })
  mockSendErr.setSendError(new Error('socket write failed'))
  const healthPromise = transportSendErr.health!()
  await new Promise((r) => setTimeout(r, 10))
  mockSendErr.triggerOpen()
  await assert.rejects(() => healthPromise, /socket write failed/)

  const execPromise = transportSendErr.exec('echo', ['hi'])
  await assert.rejects(() => execPromise, /socket write failed/)
  transportSendErr.close()

  // 2. Hung RPC enforces rpcTimeoutMs cleanly.
  const mockRpcTimeout = createMockWebSocket()
  const transportRpcTimeout = createCloudRelayHostTransport({
    vmId: 'vm_rpc_timeout',
    name: 'Cloud Mac',
    relayWsUrl: 'wss://relay.example.com',
    getWorkOSAccessToken: async () => 'tok-rpc-timeout',
    connectWebSocket: () => mockRpcTimeout.client,
    rpcTimeoutMs: 25,
  })
  const hungHealth = transportRpcTimeout.health!()
  await new Promise((r) => setTimeout(r, 10))
  mockRpcTimeout.triggerOpen()
  await assert.rejects(() => hungHealth, /RPC timed out \(health\)/)
  transportRpcTimeout.close()

  // 3. transport.close() settles pending RPC, active spawn exit handle, and WebRTC offer immediately.
  const mockClose = createMockWebSocket()
  const transportClose = createCloudRelayHostTransport({
    vmId: 'vm_close_all',
    name: 'Cloud Mac',
    relayWsUrl: 'wss://relay.example.com',
    getWorkOSAccessToken: async () => 'tok-close',
    connectWebSocket: () => mockClose.client,
    rpcTimeoutMs: 10_000,
  })
  const rtcPromise = transportClose.openWebRtcSignaling!()
  await new Promise((r) => setTimeout(r, 10))
  mockClose.triggerOpen()
  const rtc = await rtcPromise

  const pendingHealth = transportClose.health!()
  const pendingOffer = rtc.sendOffer('v=0\r\n', 10_000)

  const spawnPromise = transportClose.spawn('sleep', ['60'])
  await new Promise((r) => setTimeout(r, 10))
  const spawnEnv = JSON.parse(
    mockClose.sentPayloads.find((p) => p.includes('"method":"spawn"')) ?? '{}',
  ) as { requestId?: string }
  assert.ok(spawnEnv.requestId)
  mockClose.triggerMessage(JSON.stringify({
    type: 'rpc.response',
    requestId: spawnEnv.requestId,
    vmId: 'vm_close_all',
    ok: true,
    result: { pid: 99 },
  }))
  const proc = await spawnPromise
  const exitPromise = new Promise<number | null>((resolve) => {
    proc.once('exit', (code: number | null) => resolve(code))
  })

  const closeStartedAt = Date.now()
  transportClose.close()

  await assert.rejects(() => pendingHealth, /transport closed/)
  await assert.rejects(() => pendingOffer, /transport closed/)
  assert.equal(await exitPromise, null)
  assert.ok(Date.now() - closeStartedAt < 1_000)

  // Calling sendOffer or sendIceCandidate after close fails immediately instead of hanging.
  await assert.rejects(() => rtc.sendOffer('v=0\r\n', 10_000), /transport closed/)
  assert.doesNotThrow(() => rtc.sendIceCandidate({ candidate: 'x' }))
})

test('openWebRtcSignaling rejects fast on post-close sendOffer, sync send error, and disconnect', async () => {
  const mockWs = createMockWebSocket()
  const transport = createCloudRelayHostTransport({
    vmId: 'vm_rtc',
    name: 'Cloud Mac',
    relayWsUrl: 'wss://relay.example.com',
    getWorkOSAccessToken: async () => 'tok-rtc',
    connectWebSocket: () => mockWs.client,
  })
  const rtcPromise = transport.openWebRtcSignaling!()
  await new Promise((r) => setTimeout(r, 10))
  mockWs.triggerOpen()
  const rtc = await rtcPromise

  // Sync send error fails immediately rather than waiting 25s.
  mockWs.setSendError(new Error('rtc write error'))
  const startedAt = Date.now()
  await assert.rejects(() => rtc.sendOffer('v=0\r\n', 10_000), /rtc write error/)
  assert.ok(Date.now() - startedAt < 1_000)

  mockWs.setSendError(null)
  rtc.close()
  await assert.rejects(() => rtc.sendOffer('v=0\r\n', 10_000), /WebRTC signaling closed/)

  const rtc2 = await transport.openWebRtcSignaling!()
  mockWs.triggerClose()
  await assert.rejects(() => rtc2.sendOffer('v=0\r\n', 10_000), /Cloud Relay disconnected/)
  transport.close()
})

test('createSshHostTransport rejects exec and spawn once closed', async () => {
  const ssh = createSshHostTransport({ name: 'mac-mini', sshHost: 'mac-mini' } as never)
  ssh.close()
  await assert.rejects(() => ssh.exec('echo', ['hi']), /SSH host transport closed/)
  await assert.rejects(() => ssh.spawn('echo', ['hi']), /SSH host transport closed/)
})
