import { mkdir, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import * as electron from 'electron'

import { runAcpLogin } from '@main/lib/agent-runtime/acp-login.ts'
import type { RuntimeAgentSettingsStatus } from '@main/lib/agent-runtime/extensions/types.ts'
import { ensureAgentRuntimeReadyForProvider } from '@main/lib/agent-runtime/runtime-provisioner.ts'
import type { AgentHarnessRuntimeProviderModelCatalog } from '@shared/agent-runtime/harness-model-catalog.ts'

import { launchAntigravityAcp } from './launch.ts'
import { discoverAntigravityModels, type AntigravitySessionCatalog } from './model-catalog.ts'

const PROJECT_AUTH_VARIABLES = [
  'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_APPLICATION_CREDENTIALS',
  'GOOGLE_CLOUD_PROJECT', 'GOOGLE_CLOUD_LOCATION', 'GOOGLE_CLOUD_QUOTA_PROJECT',
  'GOOGLE_GENAI_USE_VERTEXAI', 'GCLOUD_PROJECT', 'CLOUDSDK_CORE_PROJECT',
  'AGY_ACP_CCPA_PROJECT', 'AGY_ACP_ENABLE_OAUTH',
]

function profileDirectory(): string {
  return join(process.env.RADIUS_USER_DATA_PATH ?? electron.app.getPath('userData'), 'antigravity')
}

function verifiedSignInPath(): string {
  return join(profileDirectory(), '.radius-verified-sign-in')
}

export async function getAntigravityAuthStatus(): Promise<RuntimeAgentSettingsStatus> {
  // Passive discovery must not launch the CLI or touch the OS credential store.
  const login = await stat(verifiedSignInPath()).catch(() => null)
  const connected = login?.isFile() === true
  return {
    connected,
    credentialType: connected ? 'oauth' : 'none',
    credentialSource: connected ? 'ambient' : 'none',
    authLabel: 'Google account',
  }
}

export async function invalidateAntigravityAuthStatus(): Promise<void> {
  await rm(verifiedSignInPath(), { force: true })
  const { emitAgentAuthChanged } = await import('@main/lib/agent-auth/agent-auth-service.ts')
  emitAgentAuthChanged()
}

export async function spawnAntigravityAcp(cwd: string, environment?: NodeJS.ProcessEnv, signal?: AbortSignal) {
  const executable = await ensureAgentRuntimeReadyForProvider('antigravity', signal)
  if (!executable) throw new Error('Antigravity CLI is unavailable.')
  const env = { ...process.env, ...environment }
  for (const name of PROJECT_AUTH_VARIABLES) delete env[name]
  return launchAntigravityAcp(executable, cwd, profileDirectory(), env, signal)
}

export function fetchAntigravityModelCatalog(catalog: AgentHarnessRuntimeProviderModelCatalog) {
  const cwd = profileDirectory()
  return discoverAntigravityModels(catalog, cwd, signal => spawnAntigravityAcp(cwd, undefined, signal))
}

export async function runAntigravityLogin(signal?: AbortSignal): Promise<AntigravitySessionCatalog | undefined> {
  const cwd = profileDirectory()
  await mkdir(cwd, { recursive: true, mode: 0o700 })
  let configuration: AntigravitySessionCatalog | undefined
  await runAcpLogin({
    label: 'Antigravity',
    signal,
    spawn: (loginSignal) => spawnAntigravityAcp(cwd, undefined, loginSignal),
    requestErrorMessage(message) {
      if (/no browser is available/i.test(message)) {
        return 'Antigravity needs a browser on this Mac to sign in. Open a browser and retry.'
      }
      return 'Antigravity could not verify access. Check your Google account and retry.'
    },
    async verify(acp) {
      const session = await acp.newSession({ cwd, mcpServers: [] })
      if (!session.sessionId) throw new Error('Antigravity signed in, but could not start a chat session.')
      configuration = { models: session.models, configOptions: session.configOptions, modes: session.modes }
    },
  })
  signal?.throwIfAborted()
  await writeFile(verifiedSignInPath(), '', { mode: 0o600 })
  return configuration
}
