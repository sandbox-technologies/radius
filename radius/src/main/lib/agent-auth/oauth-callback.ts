import { createServer, type Server, type ServerResponse } from 'node:http'
import { renderOAuthErrorHtml, renderOAuthSuccessHtml } from './oauth-page.ts'
import {
  INFERENCE_OPENAI_CODEX_PROVIDER_NAME,
  INFERENCE_ANTHROPIC_PROVIDER_NAME,
  INFERENCE_OPENAI_CODEX_PREFERRED_CALLBACK_PORT,
  openAICodexLog,
  openAICodexWarn,
  anthropicLog,
  anthropicWarn,
  openAICodexErrorMessage,
} from './oauth-provider'
import {
  type OpenAICodexCallbackResult,
  type AnthropicCallbackResult,
  createOpenAICodexAuthorizationFlow,
  createAnthropicAuthorizationFlow,
} from './oauth-authorization'
import { isNodeError } from './provider-files'

const INFERENCE_OPENAI_CODEX_CALLBACK_HOSTS = ['127.0.0.1', '::1'] as const
const INFERENCE_OPENAI_CODEX_DYNAMIC_PORT_ATTEMPTS = 10
const INFERENCE_ANTHROPIC_CALLBACK_HOSTS = INFERENCE_OPENAI_CODEX_CALLBACK_HOSTS
const INFERENCE_ANTHROPIC_PREFERRED_CALLBACK_PORT = 53692
const INFERENCE_ANTHROPIC_DYNAMIC_PORT_ATTEMPTS = 10

function getOAuthSuccessHtml(): string {
  return renderOAuthSuccessHtml()
}

function oAuthErrorHtml(providerName: string, message: string): string {
  return renderOAuthErrorHtml(providerName, message)
}

function openAICodexErrorHtml(message: string): string {
  return oAuthErrorHtml('Codex', message)
}

function anthropicErrorHtml(message: string): string {
  return oAuthErrorHtml(INFERENCE_ANTHROPIC_PROVIDER_NAME, message)
}

type OpenAICodexCallbackBindFailure = {
  host: string
  port: number
  code?: string
  error: string
}

type OpenAICodexCallbackBindSuccess = {
  host: string
  port: number
  server: Server
}

type OpenAICodexCallbackBinding = {
  port: number
  redirectUri: string
  servers: Server[]
  boundHosts: string[]
  usedFallbackPort: boolean
  bindFailures: OpenAICodexCallbackBindFailure[]
}

type OpenAICodexCallbackListenFunction = (
  createCallbackServer: (host: string) => Server,
  host: string,
  port: number,
) => Promise<OpenAICodexCallbackBindSuccess | OpenAICodexCallbackBindFailure>

export type OpenAICodexLocalServerOptions = {
  preferredPort?: number
  dynamicPortAttempts?: number
  hosts?: readonly string[]
}

type OpenAICodexLocalServer = {
  port: number
  redirectUri: string
  boundHosts: string[]
  usedFallbackPort: boolean
  bindFailures: OpenAICodexCallbackBindFailure[]
  close: () => void
  cancelWait: () => void
  waitForCallback: () => Promise<OpenAICodexCallbackResult | null>
}

type AnthropicLocalServer = Omit<OpenAICodexLocalServer, 'waitForCallback'> & {
  waitForCallback: () => Promise<AnthropicCallbackResult | null>
}

function createOpenAICodexRedirectUri(port: number): string {
  return `http://localhost:${port}/auth/callback`
}

function sendOpenAICodexCallbackResponse(
  response: ServerResponse,
  statusCode: number,
  body: string,
): void {
  response.statusCode = statusCode
  response.setHeader('Content-Type', 'text/html; charset=utf-8')
  response.end(body)
}

function formatOpenAICodexBindFailures(
  failures: readonly OpenAICodexCallbackBindFailure[],
): string[] {
  return failures.map((failure) => `${failure.host}:${failure.port}:${failure.code ?? failure.error}`)
}

async function closeOpenAICodexServers(servers: readonly Server[]): Promise<void> {
  await Promise.all(servers.map((server) => new Promise<void>((resolve) => {
    if (!server.listening) {
      resolve()
      return
    }
    server.close(() => resolve())
  })))
}

function getOpenAICodexAddressPort(server: Server, requestedPort: number): number {
  const address = server.address()
  if (address && typeof address === 'object' && 'port' in address && typeof address.port === 'number') {
    return address.port
  }
  return requestedPort
}

function createOpenAICodexCallbackBinding(
  successes: readonly OpenAICodexCallbackBindSuccess[],
  usedFallbackPort: boolean,
  bindFailures: readonly OpenAICodexCallbackBindFailure[],
): OpenAICodexCallbackBinding {
  const port = successes[0]?.port
  if (!port) {
    throw new Error('No OpenAI Codex callback server was bound.')
  }
  return {
    port,
    redirectUri: createOpenAICodexRedirectUri(port),
    servers: successes.map((success) => success.server),
    boundHosts: successes.map((success) => success.host),
    usedFallbackPort,
    bindFailures: [...bindFailures],
  }
}

let openAICodexCallbackListenForTesting: OpenAICodexCallbackListenFunction | null = null

function listenOpenAICodexCallbackServerDefault(
  createCallbackServer: (host: string) => Server,
  host: string,
  port: number,
): Promise<OpenAICodexCallbackBindSuccess | OpenAICodexCallbackBindFailure> {
  return new Promise((resolve) => {
    const server = createCallbackServer(host)
    const onError = (error: Error) => {
      resolve({
        host,
        port,
        code: isNodeError(error) ? error.code : undefined,
        error: error.message,
      })
    }
    server.once('error', onError)
    server.listen(port, host, () => {
      server.off('error', onError)
      const actualPort = getOpenAICodexAddressPort(server, port)
      openAICodexLog('callback server listening', {
        host,
        port: actualPort,
        requestedPort: port,
      })
      resolve({ host, port: actualPort, server })
    })
  })
}

function listenOpenAICodexCallbackServer(
  createCallbackServer: (host: string) => Server,
  host: string,
  port: number,
): Promise<OpenAICodexCallbackBindSuccess | OpenAICodexCallbackBindFailure> {
  return openAICodexCallbackListenForTesting
    ? openAICodexCallbackListenForTesting(createCallbackServer, host, port)
    : listenOpenAICodexCallbackServerDefault(createCallbackServer, host, port)
}

function isOpenAICodexBindSuccess(
  result: OpenAICodexCallbackBindSuccess | OpenAICodexCallbackBindFailure,
): result is OpenAICodexCallbackBindSuccess {
  return 'server' in result
}

async function bindOpenAICodexPreferredCallback(
  createCallbackServer: (host: string) => Server,
  hosts: readonly string[],
  preferredPort: number,
): Promise<{
  binding: OpenAICodexCallbackBinding | null
  failures: OpenAICodexCallbackBindFailure[]
}> {
  openAICodexLog('preferred callback port bind starting', {
    port: preferredPort,
    hosts: [...hosts],
  })
  const results = await Promise.all(
    hosts.map((host) => listenOpenAICodexCallbackServer(createCallbackServer, host, preferredPort)),
  )
  const successes = results.filter(isOpenAICodexBindSuccess)
  const failures = results.filter((result): result is OpenAICodexCallbackBindFailure => !isOpenAICodexBindSuccess(result))

  if (successes.length > 0) {
    return {
      binding: createOpenAICodexCallbackBinding(successes, false, failures),
      failures,
    }
  }

  return { binding: null, failures }
}

async function bindOpenAICodexDynamicCallback(
  createCallbackServer: (host: string) => Server,
  hosts: readonly string[],
  attempts: number,
  existingFailures: readonly OpenAICodexCallbackBindFailure[],
): Promise<{
  binding: OpenAICodexCallbackBinding | null
  failures: OpenAICodexCallbackBindFailure[]
}> {
  const failures = [...existingFailures]
  const [firstHost, ...remainingHosts] = hosts
  if (!firstHost) {
    return {
      binding: null,
      failures: [
        ...failures,
        {
          host: 'none',
          port: 0,
          error: 'No loopback callback hosts were configured.',
        },
      ],
    }
  }

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    openAICodexLog('dynamic callback port bind starting', {
      attempt,
      attempts,
      hosts: [...hosts],
    })
    const firstResult = await listenOpenAICodexCallbackServer(createCallbackServer, firstHost, 0)
    if (!isOpenAICodexBindSuccess(firstResult)) {
      failures.push(firstResult)
      continue
    }

    const successes: OpenAICodexCallbackBindSuccess[] = [firstResult]
    const port = firstResult.port
    for (const host of remainingHosts) {
      const result = await listenOpenAICodexCallbackServer(createCallbackServer, host, port)
      if (isOpenAICodexBindSuccess(result)) {
        successes.push(result)
        continue
      }
      failures.push(result)
      await closeOpenAICodexServers(successes.map((success) => success.server))
      break
    }

    if (successes.length === hosts.length) {
      return {
        binding: createOpenAICodexCallbackBinding(successes, true, failures),
        failures,
      }
    }
  }

  return { binding: null, failures }
}

export async function startOpenAICodexLocalServer(
  state: string,
  options: OpenAICodexLocalServerOptions = {},
): Promise<OpenAICodexLocalServer> {
  const preferredPort = options.preferredPort ?? INFERENCE_OPENAI_CODEX_PREFERRED_CALLBACK_PORT
  const dynamicPortAttempts = options.dynamicPortAttempts ?? INFERENCE_OPENAI_CODEX_DYNAMIC_PORT_ATTEMPTS
  const hosts = options.hosts?.length ? [...options.hosts] : [...INFERENCE_OPENAI_CODEX_CALLBACK_HOSTS]
  let settleWait: ((value: OpenAICodexCallbackResult | null) => void) | undefined
  const waitForCallbackPromise = new Promise<OpenAICodexCallbackResult | null>((resolve) => {
    let settled = false
    settleWait = (value) => {
      if (settled) return
      settled = true
      resolve(value)
    }
  })

  const createCallbackServer = (host: string) => createServer((request, response) => {
    try {
      const url = new URL(request.url || '', 'http://localhost')
      const queryKeys = Array.from(new Set(url.searchParams.keys())).sort()
      openAICodexLog('callback request received', {
        host,
        method: request.method ?? 'UNKNOWN',
        pathname: url.pathname,
        queryKeys,
        remoteAddress: request.socket.remoteAddress ?? null,
      })
      if (url.pathname === '/auth/callback') {
        if (url.searchParams.get('state') !== state) {
          openAICodexWarn('callback rejected state mismatch', { host, pathname: url.pathname })
          sendOpenAICodexCallbackResponse(response, 400, openAICodexErrorHtml('State mismatch. Return to Radius and try connecting again.'))
          return
        }
        const code = url.searchParams.get('code')
        if (!code) {
          openAICodexWarn('callback rejected missing authorization code', { host, pathname: url.pathname })
          sendOpenAICodexCallbackResponse(response, 400, openAICodexErrorHtml('Missing authorization code. Return to Radius and try connecting again.'))
          return
        }
        openAICodexLog('authorization-code callback accepted', {
          host,
          codeLength: code.length,
        })
        sendOpenAICodexCallbackResponse(response, 200, getOAuthSuccessHtml())
        settleWait?.({ type: 'code', code })
        return
      }

      if (url.pathname === '/success') {
        const idToken = url.searchParams.get('id_token')
        if (!idToken) {
          openAICodexWarn('success callback rejected missing id token', { host, pathname: url.pathname })
          sendOpenAICodexCallbackResponse(response, 400, openAICodexErrorHtml('Missing Codex token. Return to Radius and try connecting again.'))
          return
        }
        openAICodexLog('id-token success callback accepted', {
          host,
          tokenLength: idToken.length,
        })
        sendOpenAICodexCallbackResponse(response, 200, getOAuthSuccessHtml())
        settleWait?.({ type: 'id_token', idToken })
        return
      }

      openAICodexWarn('callback route not found', { host, pathname: url.pathname })
      sendOpenAICodexCallbackResponse(response, 404, openAICodexErrorHtml('Callback route not found. Return to Radius and try connecting again.'))
    } catch (error) {
      openAICodexWarn('callback request failed', { host, error: openAICodexErrorMessage(error) })
      sendOpenAICodexCallbackResponse(response, 500, openAICodexErrorHtml('Internal error while processing the Codex callback.'))
    }
  })

  const preferred = await bindOpenAICodexPreferredCallback(createCallbackServer, hosts, preferredPort)
  let binding = preferred.binding
  let bindFailures = preferred.failures

  if (!binding) {
    openAICodexWarn('preferred callback port unavailable; trying dynamic callback port', {
      preferredPort,
      hosts,
      fallbackToEphemeral: true,
      bindFailures: formatOpenAICodexBindFailures(bindFailures),
    })
    const dynamic = await bindOpenAICodexDynamicCallback(
      createCallbackServer,
      hosts,
      dynamicPortAttempts,
      bindFailures,
    )
    binding = dynamic.binding
    bindFailures = dynamic.failures
  }

  if (!binding) {
    openAICodexWarn('callback server failed to bind on every localhost host', {
      preferredPort,
      hosts,
      bindFailures: formatOpenAICodexBindFailures(bindFailures),
    })
    settleWait?.(null)
    throw new Error(
      `Radius could not start the ${INFERENCE_OPENAI_CODEX_PROVIDER_NAME} OAuth callback server on a dual-loopback localhost port. Try again after closing the app using the callback port, or check Radius logs for the bind failure.`,
    )
  }

  openAICodexLog('callback server binding selected', {
    port: binding.port,
    redirectUri: binding.redirectUri,
    boundHosts: binding.boundHosts,
    fallbackToEphemeral: binding.usedFallbackPort,
    bindFailures: formatOpenAICodexBindFailures(binding.bindFailures),
  })

  return {
    port: binding.port,
    redirectUri: binding.redirectUri,
    boundHosts: binding.boundHosts,
    usedFallbackPort: binding.usedFallbackPort,
    bindFailures: binding.bindFailures,
    close: () => {
      for (const server of binding.servers) {
        server.close()
      }
      openAICodexLog('callback server closed', {
        hosts: binding.boundHosts,
        port: binding.port,
      })
    },
    cancelWait: () => {
      openAICodexLog('callback wait cancelled')
      settleWait?.(null)
    },
    waitForCallback: () => waitForCallbackPromise,
  }
}

function createAnthropicRedirectUri(port: number): string {
  return `http://localhost:${port}/callback`
}

export async function startAnthropicLocalServer(
  state: string,
  options: OpenAICodexLocalServerOptions = {},
): Promise<AnthropicLocalServer> {
  const preferredPort = options.preferredPort ?? INFERENCE_ANTHROPIC_PREFERRED_CALLBACK_PORT
  const dynamicPortAttempts = options.dynamicPortAttempts ?? INFERENCE_ANTHROPIC_DYNAMIC_PORT_ATTEMPTS
  const hosts = options.hosts?.length ? [...options.hosts] : [...INFERENCE_ANTHROPIC_CALLBACK_HOSTS]
  let settleWait: ((value: AnthropicCallbackResult | null) => void) | undefined
  const waitForCallbackPromise = new Promise<AnthropicCallbackResult | null>((resolve) => {
    let settled = false
    settleWait = (value) => {
      if (settled) return
      settled = true
      resolve(value)
    }
  })

  const createCallbackServer = (host: string) => createServer((request, response) => {
    try {
      const url = new URL(request.url || '', 'http://localhost')
      const queryKeys = Array.from(new Set(url.searchParams.keys())).sort()
      anthropicLog('callback request received', {
        host,
        method: request.method ?? 'UNKNOWN',
        pathname: url.pathname,
        queryKeys,
        remoteAddress: request.socket.remoteAddress ?? null,
      })
      if (url.pathname !== '/callback') {
        anthropicWarn('callback route not found', { host, pathname: url.pathname })
        sendOpenAICodexCallbackResponse(response, 404, anthropicErrorHtml('Callback route not found. Return to Radius and try connecting again.'))
        return
      }

      const error = url.searchParams.get('error')
      if (error) {
        anthropicWarn('callback rejected provider error', { host, error })
        sendOpenAICodexCallbackResponse(response, 400, anthropicErrorHtml('Claude Code authentication did not complete. Return to Radius and try connecting again.'))
        return
      }

      const code = url.searchParams.get('code')
      const callbackState = url.searchParams.get('state')
      if (!code || !callbackState) {
        anthropicWarn('callback rejected missing code or state', { host, pathname: url.pathname })
        sendOpenAICodexCallbackResponse(response, 400, anthropicErrorHtml('Missing Claude Code authorization code. Return to Radius and try connecting again.'))
        return
      }
      if (callbackState !== state) {
        anthropicWarn('callback rejected state mismatch', { host, pathname: url.pathname })
        sendOpenAICodexCallbackResponse(response, 400, anthropicErrorHtml('State mismatch. Return to Radius and try connecting again.'))
        return
      }

      anthropicLog('authorization-code callback accepted', {
        host,
        codeLength: code.length,
      })
      sendOpenAICodexCallbackResponse(response, 200, getOAuthSuccessHtml())
      settleWait?.({ code, state: callbackState })
    } catch (error) {
      anthropicWarn('callback request failed', { host, error: openAICodexErrorMessage(error) })
      sendOpenAICodexCallbackResponse(response, 500, anthropicErrorHtml('Internal error while processing the Claude Code callback.'))
    }
  })

  const preferred = await bindOpenAICodexPreferredCallback(createCallbackServer, hosts, preferredPort)
  let binding = preferred.binding
  let bindFailures = preferred.failures

  if (!binding) {
    anthropicWarn('preferred callback port unavailable; trying dynamic callback port', {
      preferredPort,
      hosts,
      fallbackToEphemeral: true,
      bindFailures: formatOpenAICodexBindFailures(bindFailures),
    })
    const dynamic = await bindOpenAICodexDynamicCallback(
      createCallbackServer,
      hosts,
      dynamicPortAttempts,
      bindFailures,
    )
    binding = dynamic.binding
    bindFailures = dynamic.failures
  }

  if (!binding) {
    anthropicWarn('callback server failed to bind on every localhost host', {
      preferredPort,
      hosts,
      bindFailures: formatOpenAICodexBindFailures(bindFailures),
    })
    settleWait?.(null)
    throw new Error(
      `Radius could not start the ${INFERENCE_ANTHROPIC_PROVIDER_NAME} OAuth callback server on a dual-loopback localhost port. Try again after closing the app using the callback port, or check Radius logs for the bind failure.`,
    )
  }

  const redirectUri = createAnthropicRedirectUri(binding.port)
  anthropicLog('callback server binding selected', {
    port: binding.port,
    redirectUri,
    boundHosts: binding.boundHosts,
    fallbackToEphemeral: binding.usedFallbackPort,
    bindFailures: formatOpenAICodexBindFailures(binding.bindFailures),
  })

  return {
    port: binding.port,
    redirectUri,
    boundHosts: binding.boundHosts,
    usedFallbackPort: binding.usedFallbackPort,
    bindFailures: binding.bindFailures,
    close: () => {
      for (const server of binding.servers) {
        server.close()
      }
      anthropicLog('callback server closed', {
        hosts: binding.boundHosts,
        port: binding.port,
      })
    },
    cancelWait: () => {
      anthropicLog('callback wait cancelled')
      settleWait?.(null)
    },
    waitForCallback: () => waitForCallbackPromise,
  }
}

export const __openAICodexAuthTest = {
  createOpenAICodexAuthorizationFlow,
  createOpenAICodexRedirectUri,
  setCallbackListenForTesting: (override: OpenAICodexCallbackListenFunction | null): void => {
    openAICodexCallbackListenForTesting = override
  },
  startOpenAICodexLocalServer,
}

export const __anthropicAuthTest = {
  createAnthropicAuthorizationFlow,
  createAnthropicRedirectUri,
  startAnthropicLocalServer,
}
