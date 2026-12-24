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
  type ContentBlock,
  type CreateElicitationRequest,
  type CreateElicitationResponse,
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
  /** Answers the agent's forms. Without it Radius does not offer forms to the agent. */
  requestAnswers?: (request: CreateElicitationRequest, signal: AbortSignal) => Promise<CreateElicitationResponse>
}

/** Radius's side of an ACP agent that speaks over its stdin and stdout. */
export function connectAcp(child: ChildProcessWithoutNullStreams, options: AcpClientOptions) {
  const { label, exited } = options
  const connection = client({ name: 'radius' })
    .onNotification(methods.client.session.update, ({ params }) => options.sessionUpdate?.(params))
    .onRequest(methods.client.session.requestPermission, async ({ params }) =>
      await options.requestPermission?.(params) ?? { outcome: { outcome: 'cancelled' } })
    .onRequest(methods.client.elicitation.create, async ({ params, signal }) =>
      await options.requestAnswers?.(params, signal) ?? { action: 'cancel' })
    .connect(ndJsonStream(
      Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
      Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
    ))

  const untilExit = <Response>(response: Promise<Response>): Promise<Response> =>
    Promise.race([exited, response.catch(async (error: unknown) => {
      // Output ends just before the process does. Its exit says more than
      // "connection closed", so give it a moment to arrive.
      if (connection.signal.aborted) await Promise.race([exited, delay(1000)])
      throw error
    })])
  const send = <Method extends AgentRequestMethod>(method: Method) =>
    (params: AgentRequestParamsByMethod[Method]): Promise<AgentRequestResponsesByMethod[Method]> =>
      untilExit(connection.agent.request(method, params))
  const initialize = send(methods.agent.initialize)

  return {
    async initialize(): Promise<InitializeResponse> {
      const initialized = await initialize({
        protocolVersion: PROTOCOL_VERSION,
        clientInfo: { name: 'radius', title: 'Radius', version: '1' },
        clientCapabilities: options.requestAnswers ? { elicitation: { form: {} } } : {},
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
    /** Adds a message to the running turn. Not part of ACP: agents advertise it in `_meta.steering`. */
    async steer(sessionId: string, prompt: ContentBlock[]): Promise<void> {
      const { outcome } = await untilExit(connection.agent.request<{ outcome?: string }>('_session/steering', {
        sessionId,
        prompt,
        // Without this the agent answers a late message in a turn Radius did not start.
        _meta: { steering: { idleBehavior: 'promptRequired' } },
      }))
      if (outcome !== 'injected') throw new Error(`${label} has no active prompt that accepts steering.`)
    },
    cancel: (params: { sessionId: string }) => connection.agent.notify(methods.agent.session.cancel, params),
  }
}
