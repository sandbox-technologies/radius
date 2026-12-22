import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { Readable, Writable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import {
  PROTOCOL_VERSION,
  client,
  methods,
  ndJsonStream,
  type AgentRequestMethod,
  type AgentRequestParamsByMethod,
  type AgentRequestResponsesByMethod,
  type InitializeResponse,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionNotification,
} from '@agentclientprotocol/sdk'

export type AcpClient = ReturnType<typeof connectAcp>

export interface AcpClientOptions {
  label: string
  /** Rejects when the agent process ends. */
  exited: Promise<never>
  sessionUpdate?: (notification: SessionNotification) => void | Promise<void>
  requestPermission?: (request: RequestPermissionRequest) => Promise<RequestPermissionResponse>
}

/** Radius's side of an ACP agent that speaks over its stdin and stdout. */
export function connectAcp(child: ChildProcessWithoutNullStreams, options: AcpClientOptions) {
  const { label, exited } = options
  const connection = client({ name: 'radius' })
    .onNotification(methods.client.session.update, ({ params }) => options.sessionUpdate?.(params))
    .onRequest(methods.client.session.requestPermission, async ({ params }) =>
      await options.requestPermission?.(params) ?? { outcome: { outcome: 'cancelled' } })
    .connect(ndJsonStream(
      Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
      Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
    ))

  const send = <Method extends AgentRequestMethod>(method: Method) =>
    (params: AgentRequestParamsByMethod[Method]): Promise<AgentRequestResponsesByMethod[Method]> =>
      Promise.race([exited, connection.agent.request(method, params).catch(async (error: unknown) => {
        // Output ends just before the process does. Its exit says more than
        // "connection closed", so give it a moment to arrive.
        if (connection.signal.aborted) await Promise.race([exited, delay(1000)])
        throw error
      })])
  const initialize = send(methods.agent.initialize)

  return {
    async initialize(): Promise<InitializeResponse> {
      const initialized = await initialize({
        protocolVersion: PROTOCOL_VERSION,
        clientInfo: { name: 'radius', title: 'Radius', version: '1' },
        clientCapabilities: {},
      })
      if (initialized.protocolVersion !== PROTOCOL_VERSION) throw new Error(`Unsupported ${label} protocol version.`)
      return initialized
    },
    authenticate: send(methods.agent.authenticate),
    newSession: send(methods.agent.session.new),
    loadSession: send(methods.agent.session.load),
    resumeSession: send(methods.agent.session.resume),
    setSessionMode: send(methods.agent.session.setMode),
    setSessionConfigOption: send(methods.agent.session.setConfigOption),
    prompt: send(methods.agent.session.prompt),
    cancel: (params: { sessionId: string }) => connection.agent.notify(methods.agent.session.cancel, params),
  }
}
