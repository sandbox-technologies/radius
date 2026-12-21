import { claudePreferences } from './preferences'
import {
  CLAUDE_CODE_API_KEY_CREDENTIAL_SOURCE,
  CLAUDE_CODE_NATIVE_CONFIG_CREDENTIAL_SOURCE,
  CLAUDE_CODE_OAUTH_CREDENTIAL_SOURCE,
  claudeCodeCredentialSourceFromRuntimeModel,
  type ClaudeCodeCredentialSource,
} from '@shared/claude-code/claude-code-runtime'
import type { BrowserShellChatStartRequest } from '@shared/chat/contracts'

import { getShellEnhancedProcessEnv } from '@main/lib/process-env'

import {
  buildClaudeCodeEnv,
  getUserClaudeCodeConfigStatus,
  scopeClaudeCodeEnvToHome,
  type ClaudeCodeHomeMode,
} from './user-config.ts'

export type ClaudeCodeNativeConfigMode = ClaudeCodeHomeMode

export interface ClaudeCodeResolvedNativeConfig {
  credentialSource: ClaudeCodeCredentialSource
  configMode: ClaudeCodeNativeConfigMode
  connected: boolean
  env: NodeJS.ProcessEnv
  homePath: string
  settingsPath: string
  providerLabel: string
  endpointHost?: string
}

function endpointHost(value: string | undefined): string | undefined {
  if (!value) return undefined
  try {
    return new URL(value).host || undefined
  } catch {
    return undefined
  }
}

function claudeCodeHomeModeForCredentialSource(
  credentialSource: ClaudeCodeCredentialSource,
): ClaudeCodeHomeMode {
  if (credentialSource === CLAUDE_CODE_API_KEY_CREDENTIAL_SOURCE) return 'radius-api-key'
  if (credentialSource === CLAUDE_CODE_NATIVE_CONFIG_CREDENTIAL_SOURCE) return 'user'
  return 'radius-oauth'
}

export async function resolveClaudeCodeNativeConfigForRequest(
  request: BrowserShellChatStartRequest,
  options: {
    cwd?: string
    env?: NodeJS.ProcessEnv
    environment?: Record<string, string>
    secretValues?: Record<string, string>
  } = {},
): Promise<ClaudeCodeResolvedNativeConfig> {
  const credentialSource = claudeCodeCredentialSourceFromRuntimeModel(
    request.context.runtime.model,
    request.context.runtime.credentialSource,
  )
  const configMode = claudeCodeHomeModeForCredentialSource(credentialSource)
  // Resolve the login-shell env before scoping: scoping copies the env, which
  // would otherwise read as a caller-supplied fixture downstream and skip the
  // probe, handing the CLI launchd's bare PATH.
  const loginShellEnv = await getShellEnhancedProcessEnv(options.env ?? process.env)
  const scopedEnv = scopeClaudeCodeEnvToHome(configMode, {
    ...loginShellEnv,
    ...(options.environment ?? {}),
  })
  const status = await getUserClaudeCodeConfigStatus(
    scopedEnv,
    configMode === 'radius-api-key'
      ? { allowOauth: false, secretValues: options.secretValues }
      : configMode === 'radius-oauth'
        ? { allowApiKey: false }
        : { secretValues: options.secretValues },
  )
  const env = await buildClaudeCodeEnv({
    cwd: options.cwd,
    env: scopedEnv,
    homeMode: configMode,
    secretValues: options.secretValues,
    disableExperimentalBetas: claudePreferences.claudeCodeDisableExperimentalBetas,
  })
  const resolvedEndpointHost = endpointHost(env.ANTHROPIC_BASE_URL)
  return {
    credentialSource: credentialSource ?? CLAUDE_CODE_OAUTH_CREDENTIAL_SOURCE,
    configMode,
    // The CLI lane delegates authentication and provider configuration to Claude.
    // Cloud credential chains are intentionally opaque to Radius, so let the
    // bundled Claude runtime validate them instead of requiring OAuth/API-key
    // detection here.
    connected: configMode === 'user' || status.connected,
    homePath: status.homePath,
    settingsPath: status.settingsPath,
    providerLabel: status.providerLabel,
    ...(resolvedEndpointHost ? { endpointHost: resolvedEndpointHost } : {}),
    env,
  }
}
