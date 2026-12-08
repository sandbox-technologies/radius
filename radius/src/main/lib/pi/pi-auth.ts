import type {
  OAuthAuthInfo,
  OAuthCredentials,
  OAuthPrompt,
} from '@earendil-works/pi-ai/oauth'
import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { chmod, mkdir, readFile } from 'node:fs/promises'
import { createServer, type Server, type ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import path from 'node:path'

import {
  PI_AZURE_OPENAI_PROVIDER_ID,
  getPiInferenceProviderDefinition,
  PI_OPENAI_API_PROVIDER_ID,
  PI_OPENAI_CODEX_PROVIDER_ID,
  type PiInferenceProviderId,
} from '../../../shared/pi/inference-providers.ts'
import { getPiCatalogModel } from './pi-model-catalog'
import type {
  PiCodexModelOption,
  PiRuntimeModelOverridesByProvider,
} from '../../../shared/pi/codex-models.ts'
import { writeUtf8File } from '../encoding/safe-utf8.ts'
import { radiusBrowserHome } from '../persistence/radius-browser-state.ts'
import {
  renderPiOAuthErrorHtml,
  renderPiOAuthSuccessHtml,
} from './oauth-page/pi-oauth-page.ts'

export { PI_AZURE_OPENAI_PROVIDER_ID, PI_OPENAI_API_PROVIDER_ID, PI_OPENAI_CODEX_PROVIDER_ID }
export const PI_OPENAI_CODEX_PROVIDER_NAME = 'Codex account'
export const PI_ANTHROPIC_PROVIDER_ID = 'anthropic'
export const PI_ANTHROPIC_PROVIDER_NAME = 'Claude Code'
export const PI_OAUTH_TIMEOUT_MS = 5 * 60 * 1000

const PI_AZURE_OPENAI_BASE_URL_PLACEHOLDER = 'https://YOUR_RESOURCE_NAME.openai.azure.com/openai/v1'
const PI_AZURE_OPENAI_DEPLOYMENT_PLACEHOLDER = 'YOUR_DEPLOYMENT_NAME'
const PI_AZURE_OPENAI_DEFAULT_MODEL_ID = 'gpt-5.5'
const PI_OPENAI_CODEX_CALLBACK_HOSTS = ['127.0.0.1', '::1'] as const
const PI_OPENAI_CODEX_PREFERRED_CALLBACK_PORT = 1455
const PI_OPENAI_CODEX_DYNAMIC_PORT_ATTEMPTS = 10
const PI_OPENAI_CODEX_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann'
const PI_OPENAI_CODEX_AUTHORIZE_URL = 'https://auth.openai.com/oauth/authorize'
const PI_OPENAI_CODEX_TOKEN_URL = 'https://auth.openai.com/oauth/token'
const PI_OPENAI_CODEX_SCOPE = 'openid profile email offline_access'
const PI_OPENAI_CODEX_AUTH_CLAIM = 'https://api.openai.com/auth'
const PI_OPENAI_CODEX_LOG_PREFIX = '[browser-shell:pi-auth:openai-codex]'
const PI_ANTHROPIC_CALLBACK_HOSTS = PI_OPENAI_CODEX_CALLBACK_HOSTS
const PI_ANTHROPIC_PREFERRED_CALLBACK_PORT = 53692
const PI_ANTHROPIC_DYNAMIC_PORT_ATTEMPTS = 10
const PI_ANTHROPIC_CLIENT_ID = '9d1c250a-e61b-44d9-88ed-5944d1962f5e'
const PI_ANTHROPIC_AUTHORIZE_URL = 'https://claude.com/cai/oauth/authorize'
const PI_ANTHROPIC_TOKEN_URL = 'https://platform.claude.com/v1/oauth/token'
const PI_ANTHROPIC_SCOPE = 'org:create_api_key user:profile user:inference user:sessions:claude_code user:mcp_servers user:file_upload'
const PI_ANTHROPIC_LOG_PREFIX = '[browser-shell:pi-auth:anthropic]'
const PI_AGENT_DIR_ENV = 'PI_CODING_AGENT_DIR'
const PI_AGENT_CONFIG_FILENAMES = ['auth.json', 'models.json'] as const
const completedLegacyPiAgentMigrationKeys = new Set<string>()

type PiOpenAICodexLogDetails = Record<string, boolean | number | string | string[] | null | undefined>

function getPiOAuthSuccessHtml(): string {
  return renderPiOAuthSuccessHtml()
}

function piOAuthErrorHtml(providerName: string, message: string): string {
  return renderPiOAuthErrorHtml(providerName, message)
}

function piOpenAICodexErrorHtml(message: string): string {
  return piOAuthErrorHtml('Codex', message)
}

function piAnthropicErrorHtml(message: string): string {
  return piOAuthErrorHtml(PI_ANTHROPIC_PROVIDER_NAME, message)
}

function piOpenAICodexLog(message: string, details: PiOpenAICodexLogDetails = {}): void {
  console.info(`${PI_OPENAI_CODEX_LOG_PREFIX} ${message}`, JSON.stringify(details))
}

function piOpenAICodexWarn(message: string, details: PiOpenAICodexLogDetails = {}): void {
  console.warn(`${PI_OPENAI_CODEX_LOG_PREFIX} ${message}`, JSON.stringify(details))
}

function piAnthropicLog(message: string, details: PiOpenAICodexLogDetails = {}): void {
  console.info(`${PI_ANTHROPIC_LOG_PREFIX} ${message}`, JSON.stringify(details))
}

function piAnthropicWarn(message: string, details: PiOpenAICodexLogDetails = {}): void {
  console.warn(`${PI_ANTHROPIC_LOG_PREFIX} ${message}`, JSON.stringify(details))
}

function describePiOpenAICodexUrl(value: string): PiOpenAICodexLogDetails {
  try {
    const url = new URL(value)
    return {
      origin: url.origin,
      pathname: url.pathname,
      queryKeys: Array.from(new Set(url.searchParams.keys())).sort(),
    }
  } catch {
    return { invalidUrl: true }
  }
}

function piOpenAICodexErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

type PiApiKeyCredential = {
  type: 'api_key'
  key: string
}

type PiOAuthCredential = {
  type: 'oauth'
} & OAuthCredentials

export type PiAuthCredential = PiApiKeyCredential | PiOAuthCredential
export type PiAuthData = Record<string, PiAuthCredential>
type PiModelsProviderConfig = Record<string, unknown>
type PiModelsConfig = Record<string, unknown> & {
  providers?: Record<string, PiModelsProviderConfig>
}
export type PiProviderAuthSource = 'auth-file' | 'environment' | 'ambient' | 'models-json' | 'none'
export type PiProviderCredentialType = 'oauth' | 'api-key' | 'ambient' | 'none'

export type PiProviderAuthStatus = {
  connected: boolean
  source: PiProviderAuthSource
  credentialType: PiProviderCredentialType
}

export type PiProviderApiKeyResolution = {
  apiKey: string
  source: Extract<PiProviderAuthSource, 'auth-file' | 'environment' | 'models-json'>
  envName?: string
}

type PiOpenAICodexCallbackResult =
  | { type: 'code'; code: string }
  | { type: 'id_token'; idToken: string }

type PiAnthropicCallbackResult = {
  code: string
  state: string
}

type PiOpenAICodexCallbackBindFailure = {
  host: string
  port: number
  code?: string
  error: string
}

type PiOpenAICodexCallbackBindSuccess = {
  host: string
  port: number
  server: Server
}

type PiOpenAICodexCallbackBinding = {
  port: number
  redirectUri: string
  servers: Server[]
  boundHosts: string[]
  usedFallbackPort: boolean
  bindFailures: PiOpenAICodexCallbackBindFailure[]
}

type PiOpenAICodexCallbackListenFunction = (
  createCallbackServer: (host: string) => Server,
  host: string,
  port: number,
) => Promise<PiOpenAICodexCallbackBindSuccess | PiOpenAICodexCallbackBindFailure>

export type PiOpenAICodexLocalServerOptions = {
  preferredPort?: number
  dynamicPortAttempts?: number
  hosts?: readonly string[]
}

export type PiAnthropicOAuthLoginOptions = PiOAuthProviderLoginOptions & {
  callbackServerOptions?: PiOpenAICodexLocalServerOptions
}

type PiOpenAICodexLocalServer = {
  port: number
  redirectUri: string
  boundHosts: string[]
  usedFallbackPort: boolean
  bindFailures: PiOpenAICodexCallbackBindFailure[]
  close: () => void
  cancelWait: () => void
  waitForCallback: () => Promise<PiOpenAICodexCallbackResult | null>
}

type PiAnthropicLocalServer = Omit<PiOpenAICodexLocalServer, 'waitForCallback'> & {
  waitForCallback: () => Promise<PiAnthropicCallbackResult | null>
}

export interface PiOAuthProviderLoginOptions {
  authPath?: string
  openExternal: (url: string) => Promise<void>
  signal?: AbortSignal
  timeoutMs?: number
  onAuth?: (info: OAuthAuthInfo) => void
  onDeviceCode?: (info: { userCode: string; verificationUri: string }) => void
  openDeviceCodeInBrowser?: boolean
  shouldOpenDeviceCodeInBrowser?: () => boolean
  onProgress?: (message: string) => void
  onPrompt?: (prompt: OAuthPrompt) => Promise<string>
}

export type PiOpenAICodexLoginOptions = PiOAuthProviderLoginOptions & {
  callbackServerOptions?: PiOpenAICodexLocalServerOptions
}

function expandTildePath(value: string): string {
  if (value === '~') return homedir()
  if (value.startsWith('~/')) return path.join(homedir(), value.slice(2))
  return value
}

export function getPiAgentDir(): string {
  const envDir = process.env[PI_AGENT_DIR_ENV]?.trim()
  return envDir ? expandTildePath(envDir) : getRadiusPiAgentDir()
}

export function getRadiusPiAgentDir(): string {
  return path.join(radiusBrowserHome(), 'pi', 'agent')
}

export function getLegacyPiAgentDir(): string {
  return path.join(homedir(), '.pi', 'agent')
}

export function getPiAuthPath(agentDir = getPiAgentDir()): string {
  return path.join(agentDir, 'auth.json')
}

export function getPiModelsPath(agentDir = getPiAgentDir()): string {
  return path.join(agentDir, 'models.json')
}

export async function ensurePiAgentDir(agentDir = getPiAgentDir()): Promise<string> {
  await mkdir(agentDir, { recursive: true, mode: 0o700 })
  return agentDir
}

function isDefaultRadiusPiAgentDir(agentDir: string): boolean {
  return !process.env[PI_AGENT_DIR_ENV]?.trim() && path.resolve(agentDir) === path.resolve(getRadiusPiAgentDir())
}

export function migrateLegacyPiAgentConfigIfNeeded({
  targetAgentDir = getPiAgentDir(),
  legacyAgentDir = getLegacyPiAgentDir(),
}: {
  targetAgentDir?: string
  legacyAgentDir?: string
} = {}): void {
  if (!isDefaultRadiusPiAgentDir(targetAgentDir)) return
  const resolvedTargetAgentDir = path.resolve(targetAgentDir)
  const resolvedLegacyAgentDir = path.resolve(legacyAgentDir)
  if (resolvedTargetAgentDir === resolvedLegacyAgentDir) return

  const migrationKey = `${resolvedTargetAgentDir}\0${resolvedLegacyAgentDir}`
  if (completedLegacyPiAgentMigrationKeys.has(migrationKey)) return

  const migratedFiles: string[] = []
  let hadCopyFailure = false
  for (const fileName of PI_AGENT_CONFIG_FILENAMES) {
    const sourcePath = path.join(resolvedLegacyAgentDir, fileName)
    const targetPath = path.join(resolvedTargetAgentDir, fileName)
    if (existsSync(targetPath) || !existsSync(sourcePath)) continue

    try {
      mkdirSync(path.dirname(targetPath), { recursive: true, mode: 0o700 })
      copyFileSync(sourcePath, targetPath)
      try {
        chmodSync(targetPath, 0o600)
      } catch {
        // Permissions are best-effort on non-POSIX filesystems.
      }
      migratedFiles.push(fileName)
    } catch (error) {
      hadCopyFailure = true
      console.warn('[browser-shell:pi-auth] skipped legacy Pi agent config migration', JSON.stringify({
        legacyAgentDir: resolvedLegacyAgentDir,
        targetAgentDir: resolvedTargetAgentDir,
        fileName,
        error: error instanceof Error ? error.message : String(error),
      }))
    }
  }

  if (migratedFiles.length > 0) {
    console.info('[browser-shell:pi-auth] migrated legacy Pi agent config into Radius Browser home', JSON.stringify({
      legacyAgentDir: resolvedLegacyAgentDir,
      targetAgentDir: resolvedTargetAgentDir,
      files: migratedFiles,
    }))
  }
  if (!hadCopyFailure) {
    completedLegacyPiAgentMigrationKeys.add(migrationKey)
  }
}

function migrateLegacyPiAgentConfigForPath(filePath: string): void {
  const agentDir = path.dirname(filePath)
  if (!isDefaultRadiusPiAgentDir(agentDir)) return
  migrateLegacyPiAgentConfigIfNeeded({ targetAgentDir: agentDir })
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error
}

function base64UrlEncode(buffer: Buffer): string {
  return buffer.toString('base64url')
}

function createPiOpenAICodexState(): string {
  return randomBytes(16).toString('hex')
}

function decodePiOpenAICodexJwt(token: string): Record<string, unknown> | null {
  const parts = token.split('.')
  if (parts.length !== 3 || !parts[1]) return null

  try {
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Record<string, unknown>
  } catch {
    return null
  }
}

function getPiOpenAICodexAccountId(token: string): string | null {
  const payload = decodePiOpenAICodexJwt(token)
  const auth = payload?.[PI_OPENAI_CODEX_AUTH_CLAIM]
  if (!auth || typeof auth !== 'object' || Array.isArray(auth)) return null
  const accountId = (auth as { chatgpt_account_id?: unknown }).chatgpt_account_id
  return typeof accountId === 'string' && accountId.length > 0 ? accountId : null
}

function getPiOpenAICodexExpires(token: string): number {
  const payload = decodePiOpenAICodexJwt(token)
  const exp = payload?.exp
  if (typeof exp === 'number' && Number.isFinite(exp) && exp > 0) {
    return exp * 1000
  }
  return Date.now() + PI_OAUTH_TIMEOUT_MS
}

export function createPiOpenAICodexCredentialsFromIdToken(idToken: string): OAuthCredentials {
  const accountId = getPiOpenAICodexAccountId(idToken)
  if (!accountId) {
    throw new Error('Failed to extract accountId from OpenAI Codex token.')
  }
  const expires = getPiOpenAICodexExpires(idToken)
  if (expires <= Date.now()) {
    piOpenAICodexWarn('id-token callback rejected because token is expired', {
      expiredMsAgo: Date.now() - expires,
    })
    throw new Error('OpenAI Codex token is already expired. Return to Radius and try connecting again.')
  }

  return {
    access: idToken,
    refresh: idToken,
    expires,
    accountId,
  }
}

function createPiOpenAICodexRedirectUri(port: number): string {
  return `http://localhost:${port}/auth/callback`
}

async function createPiOpenAICodexAuthorizationFlow(
  state: string,
  redirectUri: string,
): Promise<{
  state: string
  verifier: string
  url: string
}> {
  const verifier = base64UrlEncode(randomBytes(32))
  const challenge = base64UrlEncode(createHash('sha256').update(verifier).digest())
  const url = new URL(PI_OPENAI_CODEX_AUTHORIZE_URL)

  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', PI_OPENAI_CODEX_CLIENT_ID)
  url.searchParams.set('redirect_uri', redirectUri)
  url.searchParams.set('scope', PI_OPENAI_CODEX_SCOPE)
  url.searchParams.set('code_challenge', challenge)
  url.searchParams.set('code_challenge_method', 'S256')
  url.searchParams.set('state', state)
  url.searchParams.set('id_token_add_organizations', 'true')
  url.searchParams.set('codex_cli_simplified_flow', 'true')
  url.searchParams.set('originator', 'pi')

  return { state, verifier, url: url.toString() }
}

export function parsePiOpenAICodexAuthorizationInput(
  input: string,
  expectedState?: string,
): PiOpenAICodexCallbackResult | null {
  const value = input.trim()
  if (!value) return null

  let url: URL | null = null
  try {
    url = new URL(value)
  } catch {
    // Plain code or query-string fallback.
  }

  const searchParams = url?.searchParams ?? (value.includes('=') ? new URLSearchParams(value) : null)
  if (searchParams) {
    const state = searchParams.get('state') ?? undefined
    if (state && expectedState && state !== expectedState) {
      throw new Error('State mismatch')
    }
    const idToken = searchParams.get('id_token')
    if (idToken) return { type: 'id_token', idToken }
    const code = searchParams.get('code')
    if (code) return { type: 'code', code }
  }

  if (value.includes('#')) {
    const [code, state] = value.split('#', 2)
    if (state && expectedState && state !== expectedState) {
      throw new Error('State mismatch')
    }
    return code ? { type: 'code', code } : null
  }

  return { type: 'code', code: value }
}

function sendPiOpenAICodexCallbackResponse(
  response: ServerResponse,
  statusCode: number,
  body: string,
): void {
  response.statusCode = statusCode
  response.setHeader('Content-Type', 'text/html; charset=utf-8')
  response.end(body)
}

function formatPiOpenAICodexBindFailures(
  failures: readonly PiOpenAICodexCallbackBindFailure[],
): string[] {
  return failures.map((failure) => `${failure.host}:${failure.port}:${failure.code ?? failure.error}`)
}

async function closePiOpenAICodexServers(servers: readonly Server[]): Promise<void> {
  await Promise.all(servers.map((server) => new Promise<void>((resolve) => {
    if (!server.listening) {
      resolve()
      return
    }
    server.close(() => resolve())
  })))
}

function getPiOpenAICodexAddressPort(server: Server, requestedPort: number): number {
  const address = server.address()
  if (address && typeof address === 'object' && 'port' in address && typeof address.port === 'number') {
    return address.port
  }
  return requestedPort
}

function createPiOpenAICodexCallbackBinding(
  successes: readonly PiOpenAICodexCallbackBindSuccess[],
  usedFallbackPort: boolean,
  bindFailures: readonly PiOpenAICodexCallbackBindFailure[],
): PiOpenAICodexCallbackBinding {
  const port = successes[0]?.port
  if (!port) {
    throw new Error('No OpenAI Codex callback server was bound.')
  }
  return {
    port,
    redirectUri: createPiOpenAICodexRedirectUri(port),
    servers: successes.map((success) => success.server),
    boundHosts: successes.map((success) => success.host),
    usedFallbackPort,
    bindFailures: [...bindFailures],
  }
}

let piOpenAICodexCallbackListenForTesting: PiOpenAICodexCallbackListenFunction | null = null

function listenPiOpenAICodexCallbackServerDefault(
  createCallbackServer: (host: string) => Server,
  host: string,
  port: number,
): Promise<PiOpenAICodexCallbackBindSuccess | PiOpenAICodexCallbackBindFailure> {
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
      const actualPort = getPiOpenAICodexAddressPort(server, port)
      piOpenAICodexLog('callback server listening', {
        host,
        port: actualPort,
        requestedPort: port,
      })
      resolve({ host, port: actualPort, server })
    })
  })
}

function listenPiOpenAICodexCallbackServer(
  createCallbackServer: (host: string) => Server,
  host: string,
  port: number,
): Promise<PiOpenAICodexCallbackBindSuccess | PiOpenAICodexCallbackBindFailure> {
  return piOpenAICodexCallbackListenForTesting
    ? piOpenAICodexCallbackListenForTesting(createCallbackServer, host, port)
    : listenPiOpenAICodexCallbackServerDefault(createCallbackServer, host, port)
}

function isPiOpenAICodexBindSuccess(
  result: PiOpenAICodexCallbackBindSuccess | PiOpenAICodexCallbackBindFailure,
): result is PiOpenAICodexCallbackBindSuccess {
  return 'server' in result
}

async function bindPiOpenAICodexPreferredCallback(
  createCallbackServer: (host: string) => Server,
  hosts: readonly string[],
  preferredPort: number,
): Promise<{
  binding: PiOpenAICodexCallbackBinding | null
  failures: PiOpenAICodexCallbackBindFailure[]
}> {
  piOpenAICodexLog('preferred callback port bind starting', {
    port: preferredPort,
    hosts: [...hosts],
  })
  const results = await Promise.all(
    hosts.map((host) => listenPiOpenAICodexCallbackServer(createCallbackServer, host, preferredPort)),
  )
  const successes = results.filter(isPiOpenAICodexBindSuccess)
  const failures = results.filter((result): result is PiOpenAICodexCallbackBindFailure => !isPiOpenAICodexBindSuccess(result))

  if (successes.length > 0) {
    return {
      binding: createPiOpenAICodexCallbackBinding(successes, false, failures),
      failures,
    }
  }

  return { binding: null, failures }
}

async function bindPiOpenAICodexDynamicCallback(
  createCallbackServer: (host: string) => Server,
  hosts: readonly string[],
  attempts: number,
  existingFailures: readonly PiOpenAICodexCallbackBindFailure[],
): Promise<{
  binding: PiOpenAICodexCallbackBinding | null
  failures: PiOpenAICodexCallbackBindFailure[]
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
    piOpenAICodexLog('dynamic callback port bind starting', {
      attempt,
      attempts,
      hosts: [...hosts],
    })
    const firstResult = await listenPiOpenAICodexCallbackServer(createCallbackServer, firstHost, 0)
    if (!isPiOpenAICodexBindSuccess(firstResult)) {
      failures.push(firstResult)
      continue
    }

    const successes: PiOpenAICodexCallbackBindSuccess[] = [firstResult]
    const port = firstResult.port
    for (const host of remainingHosts) {
      const result = await listenPiOpenAICodexCallbackServer(createCallbackServer, host, port)
      if (isPiOpenAICodexBindSuccess(result)) {
        successes.push(result)
        continue
      }
      failures.push(result)
      await closePiOpenAICodexServers(successes.map((success) => success.server))
      break
    }

    if (successes.length === hosts.length) {
      return {
        binding: createPiOpenAICodexCallbackBinding(successes, true, failures),
        failures,
      }
    }
  }

  return { binding: null, failures }
}

async function startPiOpenAICodexLocalServer(
  state: string,
  options: PiOpenAICodexLocalServerOptions = {},
): Promise<PiOpenAICodexLocalServer> {
  const preferredPort = options.preferredPort ?? PI_OPENAI_CODEX_PREFERRED_CALLBACK_PORT
  const dynamicPortAttempts = options.dynamicPortAttempts ?? PI_OPENAI_CODEX_DYNAMIC_PORT_ATTEMPTS
  const hosts = options.hosts?.length ? [...options.hosts] : [...PI_OPENAI_CODEX_CALLBACK_HOSTS]
  let settleWait: ((value: PiOpenAICodexCallbackResult | null) => void) | undefined
  const waitForCallbackPromise = new Promise<PiOpenAICodexCallbackResult | null>((resolve) => {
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
      piOpenAICodexLog('callback request received', {
        host,
        method: request.method ?? 'UNKNOWN',
        pathname: url.pathname,
        queryKeys,
        remoteAddress: request.socket.remoteAddress ?? null,
      })
      if (url.pathname === '/auth/callback') {
        if (url.searchParams.get('state') !== state) {
          piOpenAICodexWarn('callback rejected state mismatch', { host, pathname: url.pathname })
          sendPiOpenAICodexCallbackResponse(response, 400, piOpenAICodexErrorHtml('State mismatch. Return to Radius and try connecting again.'))
          return
        }
        const code = url.searchParams.get('code')
        if (!code) {
          piOpenAICodexWarn('callback rejected missing authorization code', { host, pathname: url.pathname })
          sendPiOpenAICodexCallbackResponse(response, 400, piOpenAICodexErrorHtml('Missing authorization code. Return to Radius and try connecting again.'))
          return
        }
        piOpenAICodexLog('authorization-code callback accepted', {
          host,
          codeLength: code.length,
        })
        sendPiOpenAICodexCallbackResponse(response, 200, getPiOAuthSuccessHtml())
        settleWait?.({ type: 'code', code })
        return
      }

      if (url.pathname === '/success') {
        const idToken = url.searchParams.get('id_token')
        if (!idToken) {
          piOpenAICodexWarn('success callback rejected missing id token', { host, pathname: url.pathname })
          sendPiOpenAICodexCallbackResponse(response, 400, piOpenAICodexErrorHtml('Missing Codex token. Return to Radius and try connecting again.'))
          return
        }
        piOpenAICodexLog('id-token success callback accepted', {
          host,
          tokenLength: idToken.length,
        })
        sendPiOpenAICodexCallbackResponse(response, 200, getPiOAuthSuccessHtml())
        settleWait?.({ type: 'id_token', idToken })
        return
      }

      piOpenAICodexWarn('callback route not found', { host, pathname: url.pathname })
      sendPiOpenAICodexCallbackResponse(response, 404, piOpenAICodexErrorHtml('Callback route not found. Return to Radius and try connecting again.'))
    } catch (error) {
      piOpenAICodexWarn('callback request failed', { host, error: piOpenAICodexErrorMessage(error) })
      sendPiOpenAICodexCallbackResponse(response, 500, piOpenAICodexErrorHtml('Internal error while processing the Codex callback.'))
    }
  })

  const preferred = await bindPiOpenAICodexPreferredCallback(createCallbackServer, hosts, preferredPort)
  let binding = preferred.binding
  let bindFailures = preferred.failures

  if (!binding) {
    piOpenAICodexWarn('preferred callback port unavailable; trying dynamic callback port', {
      preferredPort,
      hosts,
      fallbackToEphemeral: true,
      bindFailures: formatPiOpenAICodexBindFailures(bindFailures),
    })
    const dynamic = await bindPiOpenAICodexDynamicCallback(
      createCallbackServer,
      hosts,
      dynamicPortAttempts,
      bindFailures,
    )
    binding = dynamic.binding
    bindFailures = dynamic.failures
  }

  if (!binding) {
    piOpenAICodexWarn('callback server failed to bind on every localhost host', {
      preferredPort,
      hosts,
      bindFailures: formatPiOpenAICodexBindFailures(bindFailures),
    })
    settleWait?.(null)
    throw new Error(
      `Radius could not start the ${PI_OPENAI_CODEX_PROVIDER_NAME} OAuth callback server on a dual-loopback localhost port. Try again after closing the app using the callback port, or check Radius logs for the bind failure.`,
    )
  }

  piOpenAICodexLog('callback server binding selected', {
    port: binding.port,
    redirectUri: binding.redirectUri,
    boundHosts: binding.boundHosts,
    fallbackToEphemeral: binding.usedFallbackPort,
    bindFailures: formatPiOpenAICodexBindFailures(binding.bindFailures),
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
      piOpenAICodexLog('callback server closed', {
        hosts: binding.boundHosts,
        port: binding.port,
      })
    },
    cancelWait: () => {
      piOpenAICodexLog('callback wait cancelled')
      settleWait?.(null)
    },
    waitForCallback: () => waitForCallbackPromise,
  }
}

function createPiAnthropicRedirectUri(port: number): string {
  return `http://localhost:${port}/callback`
}

async function createPiAnthropicAuthorizationFlow(
  state: string,
  redirectUri: string,
  scope: string = PI_ANTHROPIC_SCOPE,
): Promise<{
  state: string
  verifier: string
  url: string
}> {
  const verifier = state
  const challenge = base64UrlEncode(createHash('sha256').update(verifier).digest())
  const url = new URL(PI_ANTHROPIC_AUTHORIZE_URL)

  url.searchParams.set('code', 'true')
  url.searchParams.set('client_id', PI_ANTHROPIC_CLIENT_ID)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('redirect_uri', redirectUri)
  url.searchParams.set('scope', scope)
  url.searchParams.set('code_challenge', challenge)
  url.searchParams.set('code_challenge_method', 'S256')
  url.searchParams.set('state', state)

  return { state, verifier, url: url.toString() }
}

function createPiAnthropicState(): string {
  return base64UrlEncode(randomBytes(32))
}

export function parsePiAnthropicAuthorizationInput(
  input: string,
  expectedState?: string,
): PiAnthropicCallbackResult | null {
  const value = input.trim()
  if (!value) return null

  let url: URL | null = null
  try {
    url = new URL(value)
  } catch {
    // Plain code or query-string fallback.
  }

  const searchParams = url?.searchParams ?? (value.includes('=') ? new URLSearchParams(value) : null)
  if (searchParams) {
    const code = searchParams.get('code') ?? undefined
    const state = searchParams.get('state') ?? undefined
    if (state && expectedState && state !== expectedState) {
      throw new Error('State mismatch')
    }
    return code ? { code, state: state ?? expectedState ?? '' } : null
  }

  if (value.includes('#')) {
    const [code, state] = value.split('#', 2)
    if (state && expectedState && state !== expectedState) {
      throw new Error('State mismatch')
    }
    return code ? { code, state: state ?? expectedState ?? '' } : null
  }

  return { code: value, state: expectedState ?? '' }
}

async function startPiAnthropicLocalServer(
  state: string,
  options: PiOpenAICodexLocalServerOptions = {},
): Promise<PiAnthropicLocalServer> {
  const preferredPort = options.preferredPort ?? PI_ANTHROPIC_PREFERRED_CALLBACK_PORT
  const dynamicPortAttempts = options.dynamicPortAttempts ?? PI_ANTHROPIC_DYNAMIC_PORT_ATTEMPTS
  const hosts = options.hosts?.length ? [...options.hosts] : [...PI_ANTHROPIC_CALLBACK_HOSTS]
  let settleWait: ((value: PiAnthropicCallbackResult | null) => void) | undefined
  const waitForCallbackPromise = new Promise<PiAnthropicCallbackResult | null>((resolve) => {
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
      piAnthropicLog('callback request received', {
        host,
        method: request.method ?? 'UNKNOWN',
        pathname: url.pathname,
        queryKeys,
        remoteAddress: request.socket.remoteAddress ?? null,
      })
      if (url.pathname !== '/callback') {
        piAnthropicWarn('callback route not found', { host, pathname: url.pathname })
        sendPiOpenAICodexCallbackResponse(response, 404, piAnthropicErrorHtml('Callback route not found. Return to Radius and try connecting again.'))
        return
      }

      const error = url.searchParams.get('error')
      if (error) {
        piAnthropicWarn('callback rejected provider error', { host, error })
        sendPiOpenAICodexCallbackResponse(response, 400, piAnthropicErrorHtml('Claude Code authentication did not complete. Return to Radius and try connecting again.'))
        return
      }

      const code = url.searchParams.get('code')
      const callbackState = url.searchParams.get('state')
      if (!code || !callbackState) {
        piAnthropicWarn('callback rejected missing code or state', { host, pathname: url.pathname })
        sendPiOpenAICodexCallbackResponse(response, 400, piAnthropicErrorHtml('Missing Claude Code authorization code. Return to Radius and try connecting again.'))
        return
      }
      if (callbackState !== state) {
        piAnthropicWarn('callback rejected state mismatch', { host, pathname: url.pathname })
        sendPiOpenAICodexCallbackResponse(response, 400, piAnthropicErrorHtml('State mismatch. Return to Radius and try connecting again.'))
        return
      }

      piAnthropicLog('authorization-code callback accepted', {
        host,
        codeLength: code.length,
      })
      sendPiOpenAICodexCallbackResponse(response, 200, getPiOAuthSuccessHtml())
      settleWait?.({ code, state: callbackState })
    } catch (error) {
      piAnthropicWarn('callback request failed', { host, error: piOpenAICodexErrorMessage(error) })
      sendPiOpenAICodexCallbackResponse(response, 500, piAnthropicErrorHtml('Internal error while processing the Claude Code callback.'))
    }
  })

  const preferred = await bindPiOpenAICodexPreferredCallback(createCallbackServer, hosts, preferredPort)
  let binding = preferred.binding
  let bindFailures = preferred.failures

  if (!binding) {
    piAnthropicWarn('preferred callback port unavailable; trying dynamic callback port', {
      preferredPort,
      hosts,
      fallbackToEphemeral: true,
      bindFailures: formatPiOpenAICodexBindFailures(bindFailures),
    })
    const dynamic = await bindPiOpenAICodexDynamicCallback(
      createCallbackServer,
      hosts,
      dynamicPortAttempts,
      bindFailures,
    )
    binding = dynamic.binding
    bindFailures = dynamic.failures
  }

  if (!binding) {
    piAnthropicWarn('callback server failed to bind on every localhost host', {
      preferredPort,
      hosts,
      bindFailures: formatPiOpenAICodexBindFailures(bindFailures),
    })
    settleWait?.(null)
    throw new Error(
      `Radius could not start the ${PI_ANTHROPIC_PROVIDER_NAME} OAuth callback server on a dual-loopback localhost port. Try again after closing the app using the callback port, or check Radius logs for the bind failure.`,
    )
  }

  const redirectUri = createPiAnthropicRedirectUri(binding.port)
  piAnthropicLog('callback server binding selected', {
    port: binding.port,
    redirectUri,
    boundHosts: binding.boundHosts,
    fallbackToEphemeral: binding.usedFallbackPort,
    bindFailures: formatPiOpenAICodexBindFailures(binding.bindFailures),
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
      piAnthropicLog('callback server closed', {
        hosts: binding.boundHosts,
        port: binding.port,
      })
    },
    cancelWait: () => {
      piAnthropicLog('callback wait cancelled')
      settleWait?.(null)
    },
    waitForCallback: () => waitForCallbackPromise,
  }
}

async function exchangePiOpenAICodexAuthorizationCode(
  code: string,
  verifier: string,
  redirectUri: string,
  options: { usedFallbackPort?: boolean } = {},
): Promise<OAuthCredentials> {
  piOpenAICodexLog('token exchange starting')
  const response = await fetch(PI_OPENAI_CODEX_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: PI_OPENAI_CODEX_CLIENT_ID,
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
    }),
  })
  piOpenAICodexLog('token exchange response received', {
    ok: response.ok,
    status: response.status,
  })
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    piOpenAICodexWarn('token exchange failed', {
      status: response.status,
    })
    if (options.usedFallbackPort && /redirect[_\s-]?uri|redirect/i.test(text)) {
      throw new Error(
        `OpenAI Codex rejected the dynamic localhost redirect URI (${response.status}). Radius used a dynamic callback port because localhost:${PI_OPENAI_CODEX_PREFERRED_CALLBACK_PORT} was unavailable on both loopback hosts. The OAuth client must allow the dynamic localhost redirect URI, or the preferred port must be freed manually.`,
      )
    }
    throw new Error(`OpenAI Codex token exchange failed (${response.status}): ${response.statusText || 'Unexpected response'}`)
  }

  const json = await response.json() as {
    access_token?: unknown
    refresh_token?: unknown
    expires_in?: unknown
  }
  if (
    typeof json.access_token !== 'string' ||
    typeof json.refresh_token !== 'string' ||
    typeof json.expires_in !== 'number'
  ) {
    throw new Error('OpenAI Codex token exchange response was missing required fields.')
  }

  const accountId = getPiOpenAICodexAccountId(json.access_token)
  if (!accountId) {
    throw new Error('Failed to extract accountId from OpenAI Codex token.')
  }

  return {
    access: json.access_token,
    refresh: json.refresh_token,
    expires: Date.now() + json.expires_in * 1000,
    accountId,
  }
}

interface PiAnthropicTokenResponse {
  access_token?: unknown
  refresh_token?: unknown
  expires_in?: unknown
}

async function requestPiAnthropicToken(
  code: string,
  state: string,
  verifier: string,
  redirectUri: string,
  expiresInSeconds?: number,
): Promise<PiAnthropicTokenResponse> {
  piAnthropicLog('token exchange starting')
  const response = await fetch(PI_ANTHROPIC_TOKEN_URL, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      grant_type: 'authorization_code',
      client_id: PI_ANTHROPIC_CLIENT_ID,
      code,
      state,
      redirect_uri: redirectUri,
      code_verifier: verifier,
      ...(expiresInSeconds !== undefined ? { expires_in: expiresInSeconds } : {}),
    }),
  })
  const responseBody = await response.text()
  piAnthropicLog('token exchange response received', {
    ok: response.ok,
    status: response.status,
  })
  if (!response.ok) {
    piAnthropicWarn('token exchange failed', { status: response.status })
    throw new Error(`Claude Code token exchange failed (${response.status}): ${response.statusText || 'Unexpected response'}`)
  }

  try {
    return JSON.parse(responseBody) as PiAnthropicTokenResponse
  } catch {
    throw new Error('Claude Code token exchange response was not valid JSON.')
  }
}

async function exchangePiAnthropicAuthorizationCode(
  code: string,
  state: string,
  verifier: string,
  redirectUri: string,
): Promise<OAuthCredentials> {
  const json = await requestPiAnthropicToken(code, state, verifier, redirectUri)
  if (
    typeof json.access_token !== 'string' ||
    typeof json.refresh_token !== 'string' ||
    typeof json.expires_in !== 'number'
  ) {
    throw new Error('Claude Code token exchange response was missing required fields.')
  }

  return {
    access: json.access_token,
    refresh: json.refresh_token,
    expires: Date.now() + json.expires_in * 1000 - 5 * 60 * 1000,
  }
}

async function refreshPiOpenAICodexCredentials(refreshToken: string): Promise<OAuthCredentials> {
  piOpenAICodexLog('token refresh starting')
  const response = await fetch(PI_OPENAI_CODEX_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: PI_OPENAI_CODEX_CLIENT_ID,
      refresh_token: refreshToken,
    }),
  })
  piOpenAICodexLog('token refresh response received', {
    ok: response.ok,
    status: response.status,
  })
  if (!response.ok) {
    piOpenAICodexWarn('token refresh failed', {
      status: response.status,
    })
    throw new Error(`OpenAI Codex token refresh failed (${response.status}): ${response.statusText || 'Unexpected response'}`)
  }

  const json = await response.json() as {
    access_token?: unknown
    refresh_token?: unknown
    expires_in?: unknown
  }
  if (
    typeof json.access_token !== 'string' ||
    typeof json.refresh_token !== 'string' ||
    typeof json.expires_in !== 'number'
  ) {
    throw new Error('OpenAI Codex token refresh response was missing required fields.')
  }

  const accountId = getPiOpenAICodexAccountId(json.access_token)
  if (!accountId) {
    throw new Error('Failed to extract accountId from refreshed OpenAI Codex token.')
  }

  return {
    access: json.access_token,
    refresh: json.refresh_token,
    expires: Date.now() + json.expires_in * 1000,
    accountId,
  }
}

async function refreshPiAnthropicCredentials(refreshToken: string): Promise<OAuthCredentials> {
  piAnthropicLog('token refresh starting')
  const response = await fetch(PI_ANTHROPIC_TOKEN_URL, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      grant_type: 'refresh_token',
      client_id: PI_ANTHROPIC_CLIENT_ID,
      refresh_token: refreshToken,
    }),
  })
  const responseBody = await response.text()
  piAnthropicLog('token refresh response received', {
    ok: response.ok,
    status: response.status,
  })
  if (!response.ok) {
    piAnthropicWarn('token refresh failed', { status: response.status })
    throw new Error(`Claude Code token refresh failed (${response.status}): ${response.statusText || 'Unexpected response'}`)
  }

  let json: {
    access_token?: unknown
    refresh_token?: unknown
    expires_in?: unknown
  }
  try {
    json = JSON.parse(responseBody) as {
      access_token?: unknown
      refresh_token?: unknown
      expires_in?: unknown
    }
  } catch {
    throw new Error('Claude Code token refresh response was not valid JSON.')
  }

  if (
    typeof json.access_token !== 'string' ||
    typeof json.refresh_token !== 'string' ||
    typeof json.expires_in !== 'number'
  ) {
    throw new Error('Claude Code token refresh response was missing required fields.')
  }

  return {
    access: json.access_token,
    refresh: json.refresh_token,
    expires: Date.now() + json.expires_in * 1000 - 5 * 60 * 1000,
  }
}

export async function readPiAuthFile(authPath = getPiAuthPath()): Promise<PiAuthData> {
  migrateLegacyPiAgentConfigForPath(authPath)

  let raw: string
  try {
    raw = await readFile(authPath, 'utf8')
  } catch (error) {
    if (isNodeError(error) && error.code === 'ENOENT') return {}
    throw error
  }

  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return parsed as PiAuthData
  } catch (error) {
    throw new Error(`Could not parse Pi auth file at ${authPath}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

export async function writePiAuthFile(auth: PiAuthData, authPath = getPiAuthPath()): Promise<void> {
  await mkdir(path.dirname(authPath), { recursive: true, mode: 0o700 })
  await writeUtf8File(authPath, `${JSON.stringify(auth, null, 2)}\n`, { mode: 0o600 })
  try {
    await chmod(authPath, 0o600)
  } catch {
    // Permissions are best-effort on non-POSIX filesystems.
  }
}

function prioritizeRecordEntry<T>(record: Record<string, T>, key: string, value: T): Record<string, T> {
  const prioritized: Record<string, T> = { [key]: value }
  for (const [entryKey, entryValue] of Object.entries(record)) {
    if (entryKey === key) continue
    prioritized[entryKey] = entryValue
  }
  return prioritized
}

export async function ensurePiProviderAuthConfig(
  providerId: PiInferenceProviderId,
  authPath = getPiAuthPath(),
): Promise<string> {
  const auth = await readPiAuthFile(authPath)
  if (auth[providerId]) {
    return authPath
  }

  await writePiAuthFile(
    prioritizeRecordEntry<PiAuthCredential>(auth, providerId, {
      type: 'api_key',
      key: '',
    }),
    authPath,
  )
  return authPath
}

export async function savePiProviderApiKey(
  providerId: PiInferenceProviderId,
  apiKey: string,
  authPath = getPiAuthPath(),
): Promise<string> {
  const trimmedApiKey = apiKey.trim()
  if (!trimmedApiKey) {
    throw new Error('Paste an API key to continue.')
  }

  const provider = getPiInferenceProviderDefinition(providerId)
  const acceptsPastedApiKey = provider.authKind === 'api-key' || providerId === PI_ANTHROPIC_PROVIDER_ID
  if (!acceptsPastedApiKey) {
    throw new Error(`${provider.shortLabel} does not accept a pasted API key.`)
  }

  const auth = await readPiAuthFile(authPath)
  await writePiAuthFile(
    prioritizeRecordEntry<PiAuthCredential>(auth, providerId, {
      type: 'api_key',
      key: trimmedApiKey,
    }),
    authPath,
  )
  return authPath
}

export async function ensurePiAuthFile(authPath = getPiAuthPath()): Promise<string> {
  migrateLegacyPiAgentConfigForPath(authPath)

  try {
    await readFile(authPath, 'utf8')
  } catch (error) {
    if (!isNodeError(error) || error.code !== 'ENOENT') throw error
    await writePiAuthFile({}, authPath)
  }
  return authPath
}

export async function ensurePiModelsConfigFile(modelsPath = getPiModelsPath()): Promise<string> {
  migrateLegacyPiAgentConfigForPath(modelsPath)

  try {
    await readFile(modelsPath, 'utf8')
  } catch (error) {
    if (!isNodeError(error) || error.code !== 'ENOENT') throw error
    await mkdir(path.dirname(modelsPath), { recursive: true, mode: 0o700 })
    await writeUtf8File(modelsPath, `${JSON.stringify({ providers: {} }, null, 2)}\n`, { mode: 0o600 })
    try {
      await chmod(modelsPath, 0o600)
    } catch {
      // Permissions are best-effort on non-POSIX filesystems.
    }
  }
  return modelsPath
}

function stripPiJsonComments(input: string): string {
  // String-aware so `//` or `/*` inside a JSON string value (e.g. a header
  // value or deployment name containing "a//b") is never mistaken for a
  // comment, which a regex pass would corrupt.
  let out = ''
  let inString = false
  let inLineComment = false
  let inBlockComment = false
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    const next = input[i + 1]
    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false
        out += ch
      }
      continue
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false
        i++
      }
      continue
    }
    if (inString) {
      out += ch
      if (ch === '\\' && i + 1 < input.length) {
        out += next
        i++
      } else if (ch === '"') {
        inString = false
      }
      continue
    }
    if (ch === '"') {
      inString = true
      out += ch
      continue
    }
    if (ch === '/' && next === '/') {
      inLineComment = true
      i++
      continue
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true
      i++
      continue
    }
    out += ch
  }
  return out
}

function addPiModelsConfigComments(json: string, config: PiModelsConfig): string {
  if (!config.providers?.[PI_AZURE_OPENAI_PROVIDER_ID]) return json

  const lines = json.split('\n')
  const commented: string[] = []
  let inAzureProvider = false

  for (const line of lines) {
    const trimmed = line.trim()

    if (trimmed === `"${PI_AZURE_OPENAI_PROVIDER_ID}": {`) {
      commented.push(
        '    // Azure OpenAI Responses: replace these placeholders with your Azure resource endpoint and deployment names.',
        '    // The API key can stay as "AZURE_OPENAI_API_KEY" when that environment variable is set.',
      )
      inAzureProvider = true
    } else if (inAzureProvider) {
      if (trimmed.startsWith('"apiKey":')) {
        commented.push(
          '      // API key source. Use "AZURE_OPENAI_API_KEY" for an environment variable, or a literal key for local testing.',
        )
      } else if (trimmed.startsWith('"headers":')) {
        commented.push('      // Optional static request headers for gateways or enterprise routing.')
      } else if (trimmed.startsWith('"baseUrl":')) {
        commented.push(
          '      // Azure resource endpoint. Keep /openai/v1 here; deployment names are mapped below.',
          '      // If you paste a /openai/deployments/<name>/responses URL, Radius normalizes it and fills the map.',
        )
      } else if (trimmed.startsWith('"deploymentName":')) {
        commented.push('      // Default Azure deployment name used for the primary Pi model.')
      } else if (trimmed.startsWith('"deploymentMap":')) {
        commented.push('      // Map Pi/OpenAI model IDs to Azure deployment names.')
      }
    }

    commented.push(line)

    if (inAzureProvider && /^ {4}},?$/.test(line)) {
      inAzureProvider = false
    }
  }

  return commented.join('\n')
}

function formatPiModelsConfig(config: PiModelsConfig): string {
  return `${addPiModelsConfigComments(JSON.stringify(config, null, 2), config)}\n`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function readPiModelsConfig(modelsPath = getPiModelsPath()): Promise<PiModelsConfig> {
  migrateLegacyPiAgentConfigForPath(modelsPath)

  let raw: string
  try {
    raw = await readFile(modelsPath, 'utf8')
  } catch (error) {
    if (!isNodeError(error) || error.code !== 'ENOENT') throw error
    return { providers: {} }
  }

  const parsed = JSON.parse(stripPiJsonComments(raw)) as PiModelsConfig
  return typeof parsed === 'object' && parsed !== null ? parsed : { providers: {} }
}

function readPiModelsConfigSync(modelsPath = getPiModelsPath()): PiModelsConfig {
  migrateLegacyPiAgentConfigForPath(modelsPath)

  let raw: string
  try {
    raw = readFileSync(modelsPath, 'utf8')
  } catch (error) {
    if (!isNodeError(error) || error.code !== 'ENOENT') throw error
    return { providers: {} }
  }

  const parsed = JSON.parse(stripPiJsonComments(raw)) as PiModelsConfig
  return typeof parsed === 'object' && parsed !== null ? parsed : { providers: {} }
}

async function writePiModelsConfig(config: PiModelsConfig, modelsPath = getPiModelsPath()): Promise<void> {
  await mkdir(path.dirname(modelsPath), { recursive: true, mode: 0o700 })
  await writeUtf8File(modelsPath, formatPiModelsConfig(config), { mode: 0o600 })
  try {
    await chmod(modelsPath, 0o600)
  } catch {
    // Permissions are best-effort on non-POSIX filesystems.
  }
}

function isAzureOpenAIDeploymentPlaceholder(value: string): boolean {
  const trimmed = value.trim()
  return trimmed.length === 0 ||
    trimmed === PI_AZURE_OPENAI_DEPLOYMENT_PLACEHOLDER ||
    /^YOUR[_-]/i.test(trimmed)
}

function parseAzureOpenAIBaseUrl(value: string): { baseUrl: string; deploymentName?: string } {
  const trimmed = value.trim().replace(/\/+$/, '')
  if (!trimmed) return { baseUrl: value }

  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return { baseUrl: value }
  }

  const pathParts = url.pathname.split('/').filter(Boolean)
  const openAiIndex = pathParts.findIndex((part) => part.toLowerCase() === 'openai')
  const deploymentsIndex = pathParts.findIndex((part, index) => (
    index > 0 &&
    part.toLowerCase() === 'deployments' &&
    pathParts[index - 1]?.toLowerCase() === 'openai'
  ))
  const rawDeploymentName = deploymentsIndex >= 0 ? pathParts[deploymentsIndex + 1] : undefined
  let deploymentName: string | undefined
  if (rawDeploymentName) {
    try {
      deploymentName = decodeURIComponent(rawDeploymentName)
    } catch {
      deploymentName = rawDeploymentName
    }
  }

  const isAzureHost =
    url.hostname.endsWith('.openai.azure.com') ||
    url.hostname.endsWith('.cognitiveservices.azure.com')
  const normalizedPath = url.pathname.replace(/\/+$/, '')

  if (deploymentName && (isAzureHost || openAiIndex >= 0)) {
    url.pathname = '/openai/v1'
    url.search = ''
    url.hash = ''
    return {
      baseUrl: url.toString().replace(/\/+$/, ''),
      deploymentName,
    }
  }

  if (isAzureHost && (normalizedPath === '' || normalizedPath === '/' || normalizedPath === '/openai')) {
    url.pathname = '/openai/v1'
    url.search = ''
    url.hash = ''
    return { baseUrl: url.toString().replace(/\/+$/, '') }
  }

  return { baseUrl: trimmed }
}

function formatAzureContextWindow(value: number | undefined): string | null {
  if (!value || !Number.isFinite(value)) return null
  if (value >= 1_000_000) return `${Math.round(value / 100_000) / 10}M`
  if (value >= 1_000) return `${Math.round(value / 1_000)}K`
  return String(value)
}

// Pi registers configured Azure `models[]` entries with `contextWindow ?? 128000`,
// so a bare `{ id, name }` deployment entry makes Pi compact at 128K even when the
// underlying model has a far larger window. When the deployment maps to a known
// logical model (e.g. gpt-5.5), copy the context window / max output Pi employs
// for that model from its catalog so compaction uses the truthful budget.
function azureDeploymentModelConfig(
  deploymentName: string,
  logicalModelId?: string,
): Record<string, unknown> {
  const catalog = logicalModelId
    ? getPiCatalogModel(PI_AZURE_OPENAI_PROVIDER_ID, logicalModelId)
    : undefined
  return {
    id: deploymentName,
    name: deploymentName,
    ...(catalog?.contextWindow ? { contextWindow: catalog.contextWindow } : {}),
    ...(catalog?.maxTokens ? { maxTokens: catalog.maxTokens } : {}),
  }
}

function azureDeploymentModelOption(
  deploymentName: string,
  label: string,
  modelId = deploymentName,
): PiCodexModelOption {
  const catalog = modelId !== deploymentName
    ? getPiCatalogModel(PI_AZURE_OPENAI_PROVIDER_ID, modelId)
    : undefined
  const thinking = catalog
    ? Boolean(catalog.reasoning)
    : modelId !== deploymentName && modelId.startsWith('gpt-5')
  const supportsImages = catalog
    ? (catalog.input?.includes('image') ?? false)
    : modelId !== deploymentName && modelId.startsWith('gpt-5')
  const contextWindow = formatAzureContextWindow(catalog?.contextWindow)
  const maxOutput = formatAzureContextWindow(catalog?.maxTokens)
  const capabilities = [
    contextWindow ? `${contextWindow} context` : null,
    maxOutput ? `${maxOutput} max output` : null,
  ].filter(Boolean).join(', ')
  return {
    modelId,
    runtimeModelId: `${PI_AZURE_OPENAI_PROVIDER_ID}/${modelId}`,
    label,
    description: modelId === deploymentName
      ? 'Azure OpenAI deployment configured in Pi models.json.'
      : `Azure OpenAI deployment for ${modelId}${capabilities ? ` (${capabilities})` : ''}.`,
    thinking,
    supportsImages,
  }
}

function modelConfigDeploymentName(model: unknown): string | null {
  if (!isRecord(model)) return null
  const rawId = typeof model.id === 'string' ? model.id.trim() : ''
  if (!rawId || isAzureOpenAIDeploymentPlaceholder(rawId)) return null
  return rawId
}

function azureDeploymentMapEntries(providerConfig: PiModelsProviderConfig): Array<{
  modelId: string
  deploymentName: string
}> {
  if (!isRecord(providerConfig.deploymentMap)) return []

  const entries: Array<{ modelId: string; deploymentName: string }> = []
  for (const [rawModelId, rawDeploymentName] of Object.entries(providerConfig.deploymentMap)) {
    if (typeof rawDeploymentName !== 'string') continue
    const modelId = rawModelId.trim()
    const deploymentName = rawDeploymentName.trim()
    if (!modelId || isAzureOpenAIDeploymentPlaceholder(modelId)) continue
    if (!deploymentName || isAzureOpenAIDeploymentPlaceholder(deploymentName)) continue
    entries.push({ modelId, deploymentName })
  }
  return entries
}

function collectAzureDeploymentModels(providerConfig: PiModelsProviderConfig | undefined): PiCodexModelOption[] {
  if (!providerConfig) return []

  const models: PiCodexModelOption[] = []
  const seen = new Set<string>()
  const addDeployment = (deploymentName: string, label?: string): void => {
    const trimmed = deploymentName.trim()
    if (!trimmed || isAzureOpenAIDeploymentPlaceholder(trimmed) || seen.has(trimmed)) return
    seen.add(trimmed)
    const displayLabel = label?.trim() || trimmed
    models.push(azureDeploymentModelOption(trimmed, displayLabel))
  }
  const addMappedDeployment = (modelId: string, deploymentName: string): void => {
    const trimmedModelId = modelId.trim()
    const trimmedDeploymentName = deploymentName.trim()
    if (
      !trimmedModelId ||
      !trimmedDeploymentName ||
      isAzureOpenAIDeploymentPlaceholder(trimmedModelId) ||
      isAzureOpenAIDeploymentPlaceholder(trimmedDeploymentName)
    ) {
      return
    }
    const key = `${trimmedModelId}->${trimmedDeploymentName}`
    if (seen.has(key)) return
    seen.add(key)
    models.push(azureDeploymentModelOption(trimmedDeploymentName, trimmedDeploymentName, trimmedModelId))
  }

  const rawModels = providerConfig.models
  if (Array.isArray(rawModels)) {
    for (const model of rawModels) {
      const deploymentName = modelConfigDeploymentName(model)
      if (!deploymentName) continue
      const label = isRecord(model) && typeof model.name === 'string' ? model.name : undefined
      addDeployment(deploymentName, label)
    }
  }

  for (const { modelId, deploymentName } of azureDeploymentMapEntries(providerConfig)) {
    addMappedDeployment(modelId, deploymentName)
  }

  if (typeof providerConfig.deploymentName === 'string') {
    addMappedDeployment(PI_AZURE_OPENAI_DEFAULT_MODEL_ID, providerConfig.deploymentName)
  }

  if (typeof providerConfig.baseUrl === 'string') {
    const parsed = parseAzureOpenAIBaseUrl(providerConfig.baseUrl)
    if (parsed.deploymentName) {
      addMappedDeployment(PI_AZURE_OPENAI_DEFAULT_MODEL_ID, parsed.deploymentName)
    }
  }

  return models
}

function defaultPiProviderModelsConfig(providerId: PiInferenceProviderId): PiModelsProviderConfig {
  const provider = getPiInferenceProviderDefinition(providerId)
  const envVar = provider.envVars?.find((name) => name.endsWith('_API_KEY')) ?? provider.envVars?.[0]
  const config: PiModelsProviderConfig = {
    apiKey: envVar ?? 'API_KEY',
    headers: {},
  }
  if (providerId === PI_AZURE_OPENAI_PROVIDER_ID) {
    config.baseUrl = PI_AZURE_OPENAI_BASE_URL_PLACEHOLDER
    config.deploymentName = PI_AZURE_OPENAI_DEPLOYMENT_PLACEHOLDER
    config.deploymentMap = {
      [PI_AZURE_OPENAI_DEFAULT_MODEL_ID]: PI_AZURE_OPENAI_DEPLOYMENT_PLACEHOLDER,
    }
  }
  return config
}

function ensureAzureDeploymentMapConfig(
  providerConfig: PiModelsProviderConfig,
  deploymentName: string,
): { config: PiModelsProviderConfig; changed: boolean } {
  const trimmed = deploymentName.trim()
  if (!trimmed || isAzureOpenAIDeploymentPlaceholder(trimmed)) {
    return { config: providerConfig, changed: false }
  }

  const rawDeploymentMap = isRecord(providerConfig.deploymentMap) ? providerConfig.deploymentMap : {}
  if (rawDeploymentMap[PI_AZURE_OPENAI_DEFAULT_MODEL_ID] === trimmed) {
    return { config: providerConfig, changed: false }
  }

  return {
    config: {
      ...providerConfig,
      deploymentName: trimmed,
      deploymentMap: {
        ...rawDeploymentMap,
        [PI_AZURE_OPENAI_DEFAULT_MODEL_ID]: trimmed,
      },
    },
    changed: true,
  }
}

function ensurePiProviderModelsConfigFields(
  providerId: PiInferenceProviderId,
  providerConfig: PiModelsProviderConfig,
): { config: PiModelsProviderConfig; changed: boolean } {
  if (providerId !== PI_AZURE_OPENAI_PROVIDER_ID) {
    return { config: providerConfig, changed: false }
  }

  let changed = false
  let nextConfig = { ...providerConfig }
  let deploymentNameFromBaseUrl: string | undefined

  if (typeof providerConfig.baseUrl === 'string') {
    const parsed = parseAzureOpenAIBaseUrl(providerConfig.baseUrl)
    deploymentNameFromBaseUrl = parsed.deploymentName
    if (parsed.baseUrl !== providerConfig.baseUrl) {
      nextConfig = {
        ...nextConfig,
        baseUrl: parsed.baseUrl,
      }
      changed = true
    }
  } else {
    nextConfig = {
      ...nextConfig,
      baseUrl: PI_AZURE_OPENAI_BASE_URL_PLACEHOLDER,
    }
    changed = true
  }

  if (!Array.isArray(nextConfig.models) || nextConfig.models.length === 0) {
    if (nextConfig.models !== undefined) {
      nextConfig = {
        ...nextConfig,
        models: undefined,
      }
      changed = true
    }
  } else {
    // Map each deployment back to the logical model it serves so model entries
    // can carry the context window / max output Pi actually employs.
    const deploymentToModelId = new Map<string, string>()
    for (const { modelId, deploymentName } of azureDeploymentMapEntries(nextConfig)) {
      deploymentToModelId.set(deploymentName, modelId)
    }

    const normalizedModels: Record<string, unknown>[] = []
    let modelsChanged = false
    for (const model of nextConfig.models) {
      const deploymentName = modelConfigDeploymentName(model)
      if (!deploymentName) {
        modelsChanged = true
        continue
      }
      const logicalModelId = deploymentToModelId.get(deploymentName)
      if (isRecord(model)) {
        const catalog = logicalModelId
          ? getPiCatalogModel(PI_AZURE_OPENAI_PROVIDER_ID, logicalModelId)
          : undefined
        const additions: Record<string, unknown> = {}
        if (model.contextWindow === undefined && catalog?.contextWindow) {
          additions.contextWindow = catalog.contextWindow
        }
        if (model.maxTokens === undefined && catalog?.maxTokens) {
          additions.maxTokens = catalog.maxTokens
        }
        if (Object.keys(additions).length > 0) {
          normalizedModels.push({ ...model, ...additions })
          modelsChanged = true
        } else {
          normalizedModels.push(model)
        }
      } else {
        normalizedModels.push(azureDeploymentModelConfig(deploymentName, logicalModelId))
        modelsChanged = true
      }
    }

    if (modelsChanged) {
      nextConfig = normalizedModels.length > 0
        ? { ...nextConfig, models: normalizedModels }
        : { ...nextConfig, models: undefined }
      changed = true
    }
  }

  if (typeof nextConfig.deploymentName !== 'string') {
    nextConfig = {
      ...nextConfig,
      deploymentName: PI_AZURE_OPENAI_DEPLOYMENT_PLACEHOLDER,
    }
    changed = true
  }

  if (!isRecord(nextConfig.deploymentMap)) {
    nextConfig = {
      ...nextConfig,
      deploymentMap: {
        [PI_AZURE_OPENAI_DEFAULT_MODEL_ID]: PI_AZURE_OPENAI_DEPLOYMENT_PLACEHOLDER,
      },
    }
    changed = true
  }

  const deploymentNames = [
    deploymentNameFromBaseUrl,
    typeof nextConfig.deploymentName === 'string' ? nextConfig.deploymentName : undefined,
  ].filter((value): value is string => Boolean(value))

  for (const deploymentName of deploymentNames) {
    const ensured = ensureAzureDeploymentMapConfig(nextConfig, deploymentName)
    nextConfig = ensured.config
    changed = changed || ensured.changed
  }

  return { config: nextConfig, changed }
}

export function getPiAzureOpenAIDeploymentNameMap(modelsPath = getPiModelsPath()): string | undefined {
  let config: PiModelsConfig
  try {
    config = readPiModelsConfigSync(modelsPath)
  } catch {
    return undefined
  }

  const providerConfig = config.providers?.[PI_AZURE_OPENAI_PROVIDER_ID]
  if (!providerConfig) return undefined

  const entries: Array<{ modelId: string; deploymentName: string }> = []
  entries.push(...azureDeploymentMapEntries(providerConfig))

  if (typeof providerConfig.deploymentName === 'string') {
    const deploymentName = providerConfig.deploymentName.trim()
    if (deploymentName && !isAzureOpenAIDeploymentPlaceholder(deploymentName)) {
      entries.push({ modelId: PI_AZURE_OPENAI_DEFAULT_MODEL_ID, deploymentName })
    }
  }

  if (typeof providerConfig.baseUrl === 'string') {
    const parsed = parseAzureOpenAIBaseUrl(providerConfig.baseUrl)
    if (parsed.deploymentName && !isAzureOpenAIDeploymentPlaceholder(parsed.deploymentName)) {
      entries.push({
        modelId: PI_AZURE_OPENAI_DEFAULT_MODEL_ID,
        deploymentName: parsed.deploymentName,
      })
    }
  }

  const seen = new Set<string>()
  const serializedEntries: string[] = []
  for (const { modelId, deploymentName } of entries) {
    const key = `${modelId}=${deploymentName}`
    if (seen.has(key)) continue
    seen.add(key)
    serializedEntries.push(key)
  }
  return serializedEntries.length > 0 ? serializedEntries.join(',') : undefined
}

export function getPiRuntimeModelOverridesFromModelsConfig(
  config: PiModelsConfig,
): PiRuntimeModelOverridesByProvider {
  const providerConfig = config.providers?.[PI_AZURE_OPENAI_PROVIDER_ID]
  const azureModels = collectAzureDeploymentModels(providerConfig)
  return azureModels.length > 0
    ? { [PI_AZURE_OPENAI_PROVIDER_ID]: Object.freeze(azureModels) }
    : {}
}

export function getPiRuntimeModelOverrides(modelsPath = getPiModelsPath()): PiRuntimeModelOverridesByProvider {
  try {
    return getPiRuntimeModelOverridesFromModelsConfig(readPiModelsConfigSync(modelsPath))
  } catch {
    return {}
  }
}

export async function ensurePiProviderModelsConfig(
  providerId: PiInferenceProviderId,
  modelsPath = getPiModelsPath(),
): Promise<string> {
  const config = await readPiModelsConfig(modelsPath)
  const providers = config.providers && typeof config.providers === 'object'
    ? config.providers
    : {}
  const providerConfig = providers[providerId]
  if (providerConfig) {
    const ensured = ensurePiProviderModelsConfigFields(providerId, providerConfig)
    if (!ensured.changed) {
      return modelsPath
    }
    await writePiModelsConfig({
      ...config,
      providers: {
        ...providers,
        [providerId]: ensured.config,
      },
    }, modelsPath)
    return modelsPath
  }

  await writePiModelsConfig({
    ...config,
    providers: prioritizeRecordEntry(providers, providerId, defaultPiProviderModelsConfig(providerId)),
  }, modelsPath)
  return modelsPath
}

export function isPiOAuthCredential(value: PiAuthCredential | undefined): value is PiOAuthCredential {
  return value?.type === 'oauth' &&
    typeof value.access === 'string' &&
    value.access.length > 0 &&
    typeof value.refresh === 'string' &&
    value.refresh.length > 0
}

export function isPiConfiguredCredential(value: PiAuthCredential | undefined): value is PiAuthCredential {
  if (isPiOAuthCredential(value)) return true
  return value?.type === 'api_key' &&
    typeof value.key === 'string' &&
    value.key.trim().length > 0
}

export async function hasPiOpenAICodexAuth(authPath = getPiAuthPath()): Promise<boolean> {
  return hasPiProviderAuth(PI_OPENAI_CODEX_PROVIDER_ID, authPath)
}

export async function hasPiOAuthProviderAuth(
  providerId: PiInferenceProviderId,
  authPath = getPiAuthPath(),
): Promise<boolean> {
  const auth = await readPiAuthFile(authPath)
  return isPiOAuthCredential(auth[providerId])
}

export async function hasPiProviderAuth(
  providerId: PiInferenceProviderId,
  authPath = getPiAuthPath(),
): Promise<boolean> {
  return (await getPiProviderAuthStatus(providerId, authPath)).connected
}

function hasProcessEnvValue(name: string): boolean {
  const value = process.env[name]
  return typeof value === 'string' && value.trim().length > 0
}

async function launchctlGetenv(name: string): Promise<string> {
  const { execFile } = await import('node:child_process')
  return new Promise((resolve) => {
    execFile('launchctl', ['getenv', name], { encoding: 'utf8' }, (_error, stdout) => {
      resolve(stdout.trim())
    })
  })
}

async function hasRuntimeEnvValue(name: string): Promise<boolean> {
  if (hasProcessEnvValue(name)) return true
  return (await launchctlGetenv(name)).length > 0
}

async function hasAnyRuntimeEnvValue(names: readonly string[] | undefined): Promise<boolean> {
  if (!names?.length) return false
  for (const name of names) {
    if (await hasRuntimeEnvValue(name)) return true
  }
  return false
}

async function hasAllRuntimeEnvValues(names: readonly string[] | undefined): Promise<boolean> {
  if (!names?.length) return true
  for (const name of names) {
    if (!await hasRuntimeEnvValue(name)) return false
  }
  return true
}

async function hasConfiguredProviderEnv(providerId: PiInferenceProviderId): Promise<boolean> {
  const provider = getPiInferenceProviderDefinition(providerId)
  if (!provider.envVars?.length && !provider.requiredAnyEnvVars?.length) return false

  const hasPrimaryCredential = provider.envVars?.length
    ? await hasAnyRuntimeEnvValue(provider.envVars)
    : true
  if (!hasPrimaryCredential) return false

  if (provider.requiredEnvVars?.length && !await hasAllRuntimeEnvValues(provider.requiredEnvVars)) {
    return false
  }

  if (provider.requiredAnyEnvVars?.length && !await hasAnyRuntimeEnvValue(provider.requiredAnyEnvVars)) {
    return false
  }

  if (providerId === 'amazon-bedrock') {
    const hasAccessKey = await hasRuntimeEnvValue('AWS_ACCESS_KEY_ID')
    const hasNonPairCredential = await hasAnyRuntimeEnvValue([
      'AWS_PROFILE',
      'AWS_BEARER_TOKEN_BEDROCK',
      'AWS_CONTAINER_CREDENTIALS_RELATIVE_URI',
      'AWS_CONTAINER_CREDENTIALS_FULL_URI',
      'AWS_WEB_IDENTITY_TOKEN_FILE',
    ])
    return hasNonPairCredential || (hasAccessKey && await hasRuntimeEnvValue('AWS_SECRET_ACCESS_KEY'))
  }

  if (providerId === 'google-vertex' && await hasRuntimeEnvValue('GOOGLE_CLOUD_API_KEY')) {
    return hasAllRuntimeEnvValues(provider.requiredEnvVars)
  }

  return true
}

async function providerEnvCredentialType(providerId: PiInferenceProviderId): Promise<PiProviderCredentialType> {
  if (providerId === 'anthropic' && await hasRuntimeEnvValue('ANTHROPIC_OAUTH_TOKEN')) {
    return 'oauth'
  }
  return 'api-key'
}

async function hasConfiguredProviderCredentialEnv(
  providerId: PiInferenceProviderId,
  credentialType: Exclude<PiProviderCredentialType, 'ambient' | 'none'>,
): Promise<boolean> {
  if (providerId === 'anthropic') {
    return credentialType === 'oauth'
      ? hasRuntimeEnvValue('ANTHROPIC_OAUTH_TOKEN')
      : hasRuntimeEnvValue('ANTHROPIC_API_KEY')
  }

  if (credentialType !== 'api-key') return false
  if (!await hasConfiguredProviderEnv(providerId)) return false
  return (await providerEnvCredentialType(providerId)) === 'api-key'
}

async function hasGoogleVertexAmbientAuth(providerId: PiInferenceProviderId): Promise<boolean> {
  if (providerId !== 'google-vertex') return false

  const hasProject = await hasAnyRuntimeEnvValue(['GOOGLE_CLOUD_PROJECT', 'GCLOUD_PROJECT'])
  const hasLocation = await hasRuntimeEnvValue('GOOGLE_CLOUD_LOCATION')
  if (!hasProject || !hasLocation) return false

  const credentialsPath = process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim()
  if (credentialsPath) {
    try {
      await readFile(expandTildePath(credentialsPath))
      return true
    } catch {
      return false
    }
  }

  try {
    await readFile(path.join(homedir(), '.config', 'gcloud', 'application_default_credentials.json'))
    return true
  } catch {
    return false
  }
}

async function hasProviderModelsJsonConfig(
  providerId: PiInferenceProviderId,
  modelsPath = getPiModelsPath(),
): Promise<boolean> {
  try {
    const parsed = await readPiModelsConfig(modelsPath)
    const apiKey = parsed.providers?.[providerId]?.apiKey
    return typeof apiKey === 'string' && apiKey.trim().length > 0
  } catch {
    return false
  }
}

export async function getPiProviderAuthStatus(
  providerId: PiInferenceProviderId,
  authPath = getPiAuthPath(),
): Promise<PiProviderAuthStatus> {
  const auth = await readPiAuthFile(authPath)
  const credential = auth[providerId]
  if (isPiConfiguredCredential(credential)) {
    return {
      connected: true,
      source: 'auth-file',
      credentialType: credential.type === 'oauth' ? 'oauth' : 'api-key',
    }
  }

  if (await hasProviderModelsJsonConfig(providerId, getPiModelsPath(path.dirname(authPath)))) {
    return { connected: true, source: 'models-json', credentialType: 'api-key' }
  }

  if (await hasConfiguredProviderEnv(providerId)) {
    return {
      connected: true,
      source: 'environment',
      credentialType: await providerEnvCredentialType(providerId),
    }
  }

  if (await hasGoogleVertexAmbientAuth(providerId)) {
    return { connected: true, source: 'ambient', credentialType: 'ambient' }
  }

  return { connected: false, source: 'none', credentialType: 'none' }
}

function isLikelyEnvVarReference(value: string): boolean {
  return /^[A-Z_][A-Z0-9_]*$/.test(value)
}

async function runtimeEnvValue(name: string): Promise<string | null> {
  const processValue = process.env[name]?.trim()
  if (processValue) return processValue
  const launchctlValue = (await launchctlGetenv(name)).trim()
  return launchctlValue || null
}

function providerApiKeyEnvVars(providerId: PiInferenceProviderId): readonly string[] {
  return getPiInferenceProviderDefinition(providerId).envVars ?? []
}

export async function readPiProviderModelsConfig(
  providerId: PiInferenceProviderId,
  modelsPath = getPiModelsPath(),
): Promise<PiModelsProviderConfig | null> {
  const config = await readPiModelsConfig(modelsPath)
  const providerConfig = config.providers?.[providerId]
  return providerConfig && typeof providerConfig === 'object' ? providerConfig : null
}

export async function readPiProviderApiKey(
  providerId: PiInferenceProviderId,
  authPath = getPiAuthPath(),
): Promise<PiProviderApiKeyResolution | null> {
  const auth = await readPiAuthFile(authPath)
  const credential = auth[providerId]
  if (credential?.type === 'api_key' && typeof credential.key === 'string') {
    const apiKey = credential.key.trim()
    if (apiKey) return { apiKey, source: 'auth-file' }
  }

  const modelsPath = getPiModelsPath(path.dirname(authPath))
  try {
    const providerConfig = await readPiProviderModelsConfig(providerId, modelsPath)
    const rawApiKey = typeof providerConfig?.apiKey === 'string' ? providerConfig.apiKey.trim() : ''
    if (rawApiKey) {
      const envValue = isLikelyEnvVarReference(rawApiKey) ? await runtimeEnvValue(rawApiKey) : null
      if (envValue) return { apiKey: envValue, source: 'models-json', envName: rawApiKey }
      if (!isLikelyEnvVarReference(rawApiKey)) return { apiKey: rawApiKey, source: 'models-json' }
    }
  } catch {
    // Fall through to environment-based credentials.
  }

  for (const envName of providerApiKeyEnvVars(providerId)) {
    const apiKey = await runtimeEnvValue(envName)
    if (apiKey) return { apiKey, source: 'environment', envName }
  }

  return null
}

export async function getPiProviderCredentialAuthStatus(
  providerId: PiInferenceProviderId,
  credentialType: Exclude<PiProviderCredentialType, 'ambient' | 'none'>,
  authPath = getPiAuthPath(),
): Promise<PiProviderAuthStatus> {
  const auth = await readPiAuthFile(authPath)
  const credential = auth[providerId]

  if (credentialType === 'oauth') {
    if (isPiOAuthCredential(credential)) {
      return { connected: true, source: 'auth-file', credentialType: 'oauth' }
    }

    if (await hasConfiguredProviderCredentialEnv(providerId, 'oauth')) {
      return { connected: true, source: 'environment', credentialType: 'oauth' }
    }

    return { connected: false, source: 'none', credentialType: 'none' }
  }

  if (credential?.type === 'api_key' && typeof credential.key === 'string' && credential.key.trim().length > 0) {
    return { connected: true, source: 'auth-file', credentialType: 'api-key' }
  }

  if (await hasProviderModelsJsonConfig(providerId, getPiModelsPath(path.dirname(authPath)))) {
    return { connected: true, source: 'models-json', credentialType: 'api-key' }
  }

  if (await hasConfiguredProviderCredentialEnv(providerId, 'api-key')) {
    return { connected: true, source: 'environment', credentialType: 'api-key' }
  }

  return { connected: false, source: 'none', credentialType: 'none' }
}

export async function savePiOAuthProviderAuth(
  providerId: PiInferenceProviderId,
  credentials: OAuthCredentials,
  authPath = getPiAuthPath(),
): Promise<void> {
  if (providerId === PI_OPENAI_CODEX_PROVIDER_ID) {
    piOpenAICodexLog('auth file save starting', {
      authPath,
      hasAccessToken: Boolean(credentials.access),
      hasRefreshToken: Boolean(credentials.refresh),
      hasAccountId: Boolean(credentials.accountId),
      expiresInMs: credentials.expires - Date.now(),
    })
  }
  const auth = await readPiAuthFile(authPath)
  auth[providerId] = {
    type: 'oauth',
    ...credentials,
  }
  await writePiAuthFile(auth, authPath)
  if (providerId === PI_OPENAI_CODEX_PROVIDER_ID) {
    piOpenAICodexLog('auth file save finished', {
      authPath,
      providerCount: Object.keys(auth).length,
      providerId,
    })
  }
}

export async function savePiOpenAICodexAuth(
  credentials: OAuthCredentials,
  authPath = getPiAuthPath(),
): Promise<void> {
  await savePiOAuthProviderAuth(PI_OPENAI_CODEX_PROVIDER_ID, credentials, authPath)
}

export async function refreshPiOAuthProviderAuth(
  providerId: PiInferenceProviderId,
  authPath = getPiAuthPath(),
): Promise<boolean> {
  if (
    providerId !== PI_OPENAI_CODEX_PROVIDER_ID &&
    providerId !== PI_ANTHROPIC_PROVIDER_ID
  ) {
    return false
  }

  const isAnthropic = providerId === PI_ANTHROPIC_PROVIDER_ID
  const warn = isAnthropic ? piAnthropicWarn : piOpenAICodexWarn
  const log = isAnthropic ? piAnthropicLog : piOpenAICodexLog

  const auth = await readPiAuthFile(authPath)
  const credential = auth[providerId]
  if (!isPiOAuthCredential(credential)) {
    warn('token refresh skipped because no oauth credential is stored', { providerId })
    return false
  }

  const refreshed = isAnthropic
    ? await refreshPiAnthropicCredentials(credential.refresh)
    : await refreshPiOpenAICodexCredentials(credential.refresh)
  await savePiOAuthProviderAuth(providerId, refreshed, authPath)
  log('token refresh saved', {
    providerId,
    hasAccessToken: Boolean(refreshed.access),
    hasRefreshToken: Boolean(refreshed.refresh),
    hasAccountId: Boolean(refreshed.accountId),
    expiresInMs: refreshed.expires - Date.now(),
  })
  return true
}

export async function clearPiOAuthProviderAuth(
  providerId: PiInferenceProviderId,
  authPath = getPiAuthPath(),
): Promise<void> {
  const auth = await readPiAuthFile(authPath)
  delete auth[providerId]
  await writePiAuthFile(auth, authPath)
}

export async function clearPiOpenAICodexAuth(authPath = getPiAuthPath()): Promise<void> {
  await clearPiOAuthProviderAuth(PI_OPENAI_CODEX_PROVIDER_ID, authPath)
}

function promptNotSupported(prompt: OAuthPrompt): Promise<string> {
  if (prompt.allowEmpty) return Promise.resolve('')

  return Promise.reject(new Error(
    `${prompt.message} Radius could not finish the browser callback automatically. Try connecting the inference provider again and complete the browser login window.`,
  ))
}

function createPiOAuthAbortError(providerName: string): Error {
  const error = new Error(`${providerName} login canceled.`)
  error.name = 'AbortError'
  return error
}

function throwIfPiOAuthAborted(signal: AbortSignal | undefined, providerName: string): void {
  if (signal?.aborted) {
    throw createPiOAuthAbortError(providerName)
  }
}

function addPiOAuthAbortListener(
  signal: AbortSignal | undefined,
  onAbort: () => void,
): () => void {
  if (!signal) return () => {}
  if (signal.aborted) {
    onAbort()
    return () => {}
  }
  signal.addEventListener('abort', onAbort, { once: true })
  return () => signal.removeEventListener('abort', onAbort)
}

/**
 * The browser half of a Claude sign-in: opens the consent page, waits for the
 * loopback callback and hands the code to `exchange` while the callback server
 * is still up.
 */
async function runPiAnthropicAuthorization<T>(
  options: PiAnthropicOAuthLoginOptions,
  scope: string,
  exchange: (callback: PiAnthropicCallbackResult, verifier: string, redirectUri: string) => Promise<T>,
): Promise<T> {
  throwIfPiOAuthAborted(options.signal, PI_ANTHROPIC_PROVIDER_NAME)
  const state = createPiAnthropicState()
  const server = await startPiAnthropicLocalServer(state, options.callbackServerOptions)
  const { verifier, url } = await createPiAnthropicAuthorizationFlow(state, server.redirectUri, scope)
  piAnthropicLog('login flow created', {
    callbackHosts: server.boundHosts,
    callbackPort: server.port,
    redirectUri: server.redirectUri,
    fallbackToEphemeral: server.usedFallbackPort,
    ...describePiOpenAICodexUrl(url),
  })

  let openError: Error | undefined
  piAnthropicLog('opening external browser', describePiOpenAICodexUrl(url))
  void options.openExternal(url)
    .then(() => {
      piAnthropicLog('external browser open call completed')
    })
    .catch((error) => {
      openError = error instanceof Error ? error : new Error(String(error))
      piAnthropicWarn('opening external browser failed', { error: openError.message })
      server.cancelWait()
    })

  options.onAuth?.({
    url,
    instructions: 'A browser tab should open. Complete the Claude Code login and wait for the "Signed in" confirmation page.',
  })

  let timeout: NodeJS.Timeout | undefined
  let removeAbortListener: (() => void) | undefined
  const abortPromise = new Promise<never>((_resolve, reject) => {
    removeAbortListener = addPiOAuthAbortListener(options.signal, () => {
      server.cancelWait()
      reject(createPiOAuthAbortError(PI_ANTHROPIC_PROVIDER_NAME))
    })
  })
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    const timeoutMs = options.timeoutMs ?? PI_OAUTH_TIMEOUT_MS
    const startedAt = Date.now()
    timeout = setTimeout(() => {
      const seconds = Math.max(1, Math.round((Date.now() - startedAt) / 1000))
      piAnthropicWarn('callback waiter timed out', { seconds })
      server.cancelWait()
      reject(new Error(`Timed out after ${seconds}s waiting for ${PI_ANTHROPIC_PROVIDER_NAME} OAuth to finish in the browser.`))
    }, timeoutMs)
  })

  try {
    piAnthropicLog('waiting for callback')
    const callbackResult = await Promise.race([
      server.waitForCallback(),
      timeoutPromise,
      abortPromise,
    ])
    if (timeout) clearTimeout(timeout)
    throwIfPiOAuthAborted(options.signal, PI_ANTHROPIC_PROVIDER_NAME)
    if (openError) {
      throw new Error(`Could not open ${PI_ANTHROPIC_PROVIDER_NAME} OAuth URL: ${openError.message}`)
    }
    if (!callbackResult) {
      throw new Error(`Missing ${PI_ANTHROPIC_PROVIDER_NAME} authorization callback.`)
    }
    piAnthropicLog('callback wait completed', {
      codeLength: callbackResult.code.length,
      hasState: callbackResult.state.length > 0,
    })
    return await exchange(callbackResult, verifier, server.redirectUri)
  } finally {
    removeAbortListener?.()
    if (timeout) clearTimeout(timeout)
    server.close()
  }
}

export async function loginToPiAnthropicOAuth(options: PiAnthropicOAuthLoginOptions): Promise<void> {
  await runPiAnthropicAuthorization(options, PI_ANTHROPIC_SCOPE, async (callback, verifier, redirectUri) => {
    const credentials = await exchangePiAnthropicAuthorizationCode(callback.code, callback.state, verifier, redirectUri)
    piAnthropicLog('credentials created from callback', {
      hasAccessToken: Boolean(credentials.access),
      hasRefreshToken: Boolean(credentials.refresh),
      expiresInMs: credentials.expires - Date.now(),
    })
    await savePiOAuthProviderAuth(PI_ANTHROPIC_PROVIDER_ID, credentials, options.authPath)
  })
}

/** What `claude setup-token` asks for: inference only, valid for a year. */
const CLAUDE_CODE_LONG_LIVED_TOKEN_SCOPE = 'user:inference'
const CLAUDE_CODE_LONG_LIVED_TOKEN_SECONDS = 365 * 24 * 60 * 60

export interface ClaudeCodeLongLivedToken {
  token: string
  /** Milliseconds since the epoch. */
  expiresAt: number
}

/**
 * Mints the token `claude setup-token` prints: a one-year Claude sign-in that
 * can only run inference. Nothing is saved here and no refresh token is kept;
 * the caller decides where the token lives.
 */
export async function requestClaudeCodeLongLivedToken(
  options: PiAnthropicOAuthLoginOptions,
): Promise<ClaudeCodeLongLivedToken> {
  return runPiAnthropicAuthorization(options, CLAUDE_CODE_LONG_LIVED_TOKEN_SCOPE, async (callback, verifier, redirectUri) => {
    const json = await requestPiAnthropicToken(
      callback.code,
      callback.state,
      verifier,
      redirectUri,
      CLAUDE_CODE_LONG_LIVED_TOKEN_SECONDS,
    )
    if (typeof json.access_token !== 'string' || !json.access_token || typeof json.expires_in !== 'number') {
      throw new Error('Claude Code token exchange response was missing required fields.')
    }
    piAnthropicLog('long-lived token created from callback', { expiresInSeconds: json.expires_in })
    return { token: json.access_token, expiresAt: Date.now() + json.expires_in * 1000 }
  })
}

export async function loginToPiOpenAICodex(options: PiOpenAICodexLoginOptions): Promise<void> {
  throwIfPiOAuthAborted(options.signal, PI_OPENAI_CODEX_PROVIDER_NAME)
  const state = createPiOpenAICodexState()
  const server = await startPiOpenAICodexLocalServer(state, options.callbackServerOptions)
  const { verifier, url } = await createPiOpenAICodexAuthorizationFlow(state, server.redirectUri)
  piOpenAICodexLog('login flow created', {
    callbackHosts: server.boundHosts,
    callbackPort: server.port,
    redirectUri: server.redirectUri,
    fallbackToEphemeral: server.usedFallbackPort,
    ...describePiOpenAICodexUrl(url),
  })
  let openError: Error | undefined
  let openSettled = false
  let manualResult: PiOpenAICodexCallbackResult | null = null
  let manualError: Error | undefined
  let stopManualWaiter: (() => void) | undefined
  let removeAbortListener: (() => void) | undefined
  let loginAborted = false

  piOpenAICodexLog('opening external browser', describePiOpenAICodexUrl(url))
  void options.openExternal(url)
    .then(() => {
      openSettled = true
      piOpenAICodexLog('external browser open call completed')
    })
    .catch((error) => {
      openSettled = true
      openError = error instanceof Error ? error : new Error(String(error))
      piOpenAICodexWarn('opening external browser failed', { error: openError.message })
    })
  setTimeout(() => {
    if (!openSettled) {
      piOpenAICodexWarn('external browser open call still pending', { seconds: 3 })
    }
  }, 3_000).unref()

  options.onAuth?.({
    url,
    instructions: 'A browser tab should open. If it opens in the background, switch to the "Sign into Codex" tab and complete login.',
  })

  const manualPromise = new Promise<void>((resolve, reject) => {
    const timeoutMs = options.timeoutMs ?? PI_OAUTH_TIMEOUT_MS
    const startedAt = Date.now()
    let settled = false
    let timeout: NodeJS.Timeout
    const finish = (settle: () => void) => {
      if (settled) return
      settled = true
      clearInterval(interval)
      clearTimeout(timeout)
      settle()
    }
    const interval = setInterval(() => {
      const currentOpenError = openError
      if (currentOpenError) {
        piOpenAICodexWarn('manual waiter saw browser open error', { error: currentOpenError.message })
        finish(() => {
          reject(new Error(`Could not open ${PI_OPENAI_CODEX_PROVIDER_NAME} OAuth URL: ${currentOpenError.message}`))
        })
      }
    }, 250)
    timeout = setTimeout(() => {
      const seconds = Math.max(1, Math.round((Date.now() - startedAt) / 1000))
      piOpenAICodexWarn('manual waiter timed out', { seconds })
      finish(() => {
        const dynamicRedirectHint = server.usedFallbackPort
          ? ` Radius used a dynamic callback port because localhost:${PI_OPENAI_CODEX_PREFERRED_CALLBACK_PORT} was unavailable on both loopback hosts; if the browser showed an invalid redirect URI error, the OAuth client must allow dynamic localhost redirects.`
          : ''
        reject(new Error(`Timed out after ${seconds}s waiting for ${PI_OPENAI_CODEX_PROVIDER_NAME} OAuth to finish in the browser.${dynamicRedirectHint}`))
      })
    }, timeoutMs)
    stopManualWaiter = () => {
      piOpenAICodexLog('manual waiter stopped')
      finish(resolve)
    }
  })
    .then(async () => {
      if (loginAborted || options.signal?.aborted) return
      const input = await (options.onPrompt ?? promptNotSupported)({
        message: 'Paste the authorization code or full redirect URL:',
        allowEmpty: true,
      })
      manualResult = parsePiOpenAICodexAuthorizationInput(input, state)
      piOpenAICodexLog('manual prompt returned', {
        hasInput: input.trim().length > 0,
        resultType: manualResult?.type ?? null,
      })
      if (manualResult) server.cancelWait()
    })
    .catch((error) => {
      manualError = error instanceof Error ? error : new Error(String(error))
      piOpenAICodexWarn('manual waiter failed', { error: manualError.message })
      server.cancelWait()
    })

  const abortPromise = new Promise<never>((_resolve, reject) => {
    removeAbortListener = addPiOAuthAbortListener(options.signal, () => {
      loginAborted = true
      stopManualWaiter?.()
      server.cancelWait()
      reject(createPiOAuthAbortError(PI_OPENAI_CODEX_PROVIDER_NAME))
    })
  })

  try {
    piOpenAICodexLog('waiting for callback')
    const callbackResult = await Promise.race([
      server.waitForCallback(),
      abortPromise,
    ])
    piOpenAICodexLog('callback wait completed', { resultType: callbackResult?.type ?? null })
    throwIfPiOAuthAborted(options.signal, PI_OPENAI_CODEX_PROVIDER_NAME)
    stopManualWaiter?.()
    await manualPromise
    throwIfPiOAuthAborted(options.signal, PI_OPENAI_CODEX_PROVIDER_NAME)
    if (manualError) throw manualError

    const result = callbackResult ?? manualResult
    if (!result) {
      throw new Error('Missing OpenAI Codex authorization callback.')
    }

    const credentials = result.type === 'code'
      ? await exchangePiOpenAICodexAuthorizationCode(result.code, verifier, server.redirectUri, {
        usedFallbackPort: server.usedFallbackPort,
      })
      : createPiOpenAICodexCredentialsFromIdToken(result.idToken)
    piOpenAICodexLog('credentials created from callback', {
      resultType: result.type,
      hasAccessToken: Boolean(credentials.access),
      hasRefreshToken: Boolean(credentials.refresh),
      hasAccountId: Boolean(credentials.accountId),
      expiresInMs: credentials.expires - Date.now(),
    })
    await savePiOpenAICodexAuth(credentials, options.authPath)
  } finally {
    removeAbortListener?.()
    stopManualWaiter?.()
    server.close()
  }
}

export const __piOpenAICodexAuthTest = {
  createPiOpenAICodexAuthorizationFlow,
  createPiOpenAICodexRedirectUri,
  setCallbackListenForTesting: (override: PiOpenAICodexCallbackListenFunction | null): void => {
    piOpenAICodexCallbackListenForTesting = override
  },
  startPiOpenAICodexLocalServer,
}

export const __piAnthropicAuthTest = {
  createPiAnthropicAuthorizationFlow,
  createPiAnthropicRedirectUri,
  startPiAnthropicLocalServer,
}

export async function loginToPiOAuthProvider(
  providerId: PiInferenceProviderId,
  options: PiOAuthProviderLoginOptions,
): Promise<void> {
  if (providerId === PI_OPENAI_CODEX_PROVIDER_ID) {
    await loginToPiOpenAICodex(options)
    return
  }
  if (providerId === PI_ANTHROPIC_PROVIDER_ID) {
    await loginToPiAnthropicOAuth(options)
    return
  }

  throwIfPiOAuthAborted(options.signal, getPiInferenceProviderDefinition(providerId).label)
  const { getOAuthProvider } = await import('@earendil-works/pi-ai/oauth')
  throwIfPiOAuthAborted(options.signal, getPiInferenceProviderDefinition(providerId).label)
  const provider = getOAuthProvider(providerId)
  const providerLabel = getPiInferenceProviderDefinition(providerId).label
  if (!provider) {
    throw new Error(`The bundled inference runtime does not expose the ${providerLabel} OAuth provider in this build.`)
  }

  let authUrl: string | undefined
  let openError: Error | undefined
  let stopManualWaiter: (() => void) | undefined

  const handleAuthInfo = (info: OAuthAuthInfo): void => {
    authUrl = info.url
    void options.openExternal(info.url).catch((error) => {
      openError = error instanceof Error ? error : new Error(String(error))
    })
    options.onAuth?.(info)
  }

  const credentials = await provider.login({
    onAuth: handleAuthInfo,
    // Device-code providers (GitHub Copilot) report the verification URL and
    // user code here instead of onAuth.
    onDeviceCode: (info) => {
      options.onDeviceCode?.({
        userCode: info.userCode,
        verificationUri: info.verificationUri,
      })
      const shouldOpenInBrowser = options.shouldOpenDeviceCodeInBrowser?.()
        ?? options.openDeviceCodeInBrowser !== false
      if (shouldOpenInBrowser) {
        handleAuthInfo({
          url: info.verificationUri,
          instructions: `Enter code: ${info.userCode}`,
        })
      }
    },
    onSelect: async (prompt) => {
      const onPrompt = options.onPrompt
      if (!onPrompt) return undefined
      const labels = prompt.options.map((option) => option.label).join(', ')
      const input = (await onPrompt({ message: `${prompt.message} (${labels})` })).trim().toLowerCase()
      return prompt.options.find((option) => (
        option.id.toLowerCase() === input || option.label.toLowerCase() === input
      ))?.id
    },
    onPrompt: options.onPrompt ?? promptNotSupported,
    onProgress: options.onProgress,
    signal: options.signal,
    onManualCodeInput: () => new Promise<string>((resolve, reject) => {
      const timeoutMs = options.timeoutMs ?? PI_OAUTH_TIMEOUT_MS
      const startedAt = Date.now()
      let settled = false
      let timeout: NodeJS.Timeout
      let removeAbortListener: (() => void) | undefined
      const finish = (settle: () => void) => {
        if (settled) return
        settled = true
        clearInterval(interval)
        clearTimeout(timeout)
        removeAbortListener?.()
        settle()
      }
      const interval = setInterval(() => {
        const currentOpenError = openError
        if (currentOpenError) {
          finish(() => {
            reject(new Error(`Could not open ${providerLabel} OAuth URL${authUrl ? ` (${authUrl})` : ''}: ${currentOpenError.message}`))
          })
        }
      }, 250)
      timeout = setTimeout(() => {
        const seconds = Math.max(1, Math.round((Date.now() - startedAt) / 1000))
        finish(() => {
          reject(new Error(`Timed out after ${seconds}s waiting for ${providerLabel} OAuth to finish in the browser.`))
        })
      }, timeoutMs)
      removeAbortListener = addPiOAuthAbortListener(options.signal, () => {
        finish(() => {
          reject(createPiOAuthAbortError(providerLabel))
        })
      })
      stopManualWaiter = () => finish(() => resolve(''))
    }),
  }).finally(() => {
    stopManualWaiter?.()
  })

  throwIfPiOAuthAborted(options.signal, providerLabel)
  await savePiOAuthProviderAuth(providerId, credentials, options.authPath)
}
