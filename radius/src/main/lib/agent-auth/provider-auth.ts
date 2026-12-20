import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import {
  getInferenceProviderDefinition,
  INFERENCE_OPENAI_CODEX_PROVIDER_ID,
  type InferenceProviderId,
} from '../../../shared/agent-auth/inference-providers.ts'
import {
  expandTildePath,
  getAuthPath,
  getModelsPath,
  readAuthFile,
  isOAuthCredential,
  isConfiguredCredential,
} from './provider-files'
import { readModelsConfig, readProviderModelsConfig } from './provider-models-config'

export { INFERENCE_AZURE_OPENAI_PROVIDER_ID, INFERENCE_OPENAI_API_PROVIDER_ID, INFERENCE_OPENAI_CODEX_PROVIDER_ID } from '../../../shared/agent-auth/inference-providers.ts'
export {
  INFERENCE_OPENAI_CODEX_PROVIDER_NAME,
  INFERENCE_ANTHROPIC_PROVIDER_ID,
  INFERENCE_ANTHROPIC_PROVIDER_NAME,
  INFERENCE_OAUTH_TIMEOUT_MS,
} from './oauth-provider'
export {
  type AuthCredential,
  type AuthData,
  getAgentDir,
  getRadiusAgentDir,
  getLegacyAgentDir,
  getAuthPath,
  getModelsPath,
  ensureAgentDir,
  migrateLegacyAgentConfigIfNeeded,
  readAuthFile,
  writeAuthFile,
  ensureProviderAuthConfig,
  saveProviderApiKey,
  ensureAuthFile,
  isOAuthCredential,
  isConfiguredCredential,
} from './provider-files'
export { type OpenAICodexLocalServerOptions, __openAICodexAuthTest, __anthropicAuthTest } from './oauth-callback'
export {
  type AnthropicOAuthLoginOptions,
  type OAuthProviderLoginOptions,
  type OpenAICodexLoginOptions,
  loginToAnthropicOAuth,
  type ClaudeCodeLongLivedToken,
  requestClaudeCodeLongLivedToken,
  loginToOpenAICodex,
  loginToOAuthProvider,
} from './oauth-login'
export {
  createOpenAICodexCredentialsFromIdToken,
  saveOAuthProviderAuth,
  saveOpenAICodexAuth,
  refreshOAuthProviderAuth,
  clearOAuthProviderAuth,
  clearOpenAICodexAuth,
} from './oauth-tokens'
export { parseOpenAICodexAuthorizationInput, parseAnthropicAuthorizationInput } from './oauth-authorization'
export {
  ensureModelsConfigFile,
  getAzureOpenAIDeploymentNameMap,
  ensureProviderModelsConfig,
  readProviderModelsConfig,
} from './provider-models-config'

export type ProviderAuthSource = 'auth-file' | 'environment' | 'ambient' | 'models-json' | 'none'
export type ProviderCredentialType = 'oauth' | 'api-key' | 'ambient' | 'none'

export type ProviderAuthStatus = {
  connected: boolean
  source: ProviderAuthSource
  credentialType: ProviderCredentialType
}

export type ProviderApiKeyResolution = {
  apiKey: string
  source: Extract<ProviderAuthSource, 'auth-file' | 'environment' | 'models-json'>
  envName?: string
}

export async function hasOpenAICodexAuth(authPath = getAuthPath()): Promise<boolean> {
  return hasProviderAuth(INFERENCE_OPENAI_CODEX_PROVIDER_ID, authPath)
}

export async function hasOAuthProviderAuth(
  providerId: InferenceProviderId,
  authPath = getAuthPath(),
): Promise<boolean> {
  const auth = await readAuthFile(authPath)
  return isOAuthCredential(auth[providerId])
}

export async function hasProviderAuth(
  providerId: InferenceProviderId,
  authPath = getAuthPath(),
): Promise<boolean> {
  return (await getProviderAuthStatus(providerId, authPath)).connected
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

async function hasConfiguredProviderEnv(providerId: InferenceProviderId): Promise<boolean> {
  const provider = getInferenceProviderDefinition(providerId)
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

async function providerEnvCredentialType(providerId: InferenceProviderId): Promise<ProviderCredentialType> {
  if (providerId === 'anthropic' && await hasRuntimeEnvValue('ANTHROPIC_OAUTH_TOKEN')) {
    return 'oauth'
  }
  return 'api-key'
}

async function hasConfiguredProviderCredentialEnv(
  providerId: InferenceProviderId,
  credentialType: Exclude<ProviderCredentialType, 'ambient' | 'none'>,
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

async function hasGoogleVertexAmbientAuth(providerId: InferenceProviderId): Promise<boolean> {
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
  providerId: InferenceProviderId,
  modelsPath = getModelsPath(),
): Promise<boolean> {
  try {
    const parsed = await readModelsConfig(modelsPath)
    const apiKey = parsed.providers?.[providerId]?.apiKey
    return typeof apiKey === 'string' && apiKey.trim().length > 0
  } catch {
    return false
  }
}

export async function getProviderAuthStatus(
  providerId: InferenceProviderId,
  authPath = getAuthPath(),
): Promise<ProviderAuthStatus> {
  const auth = await readAuthFile(authPath)
  const credential = auth[providerId]
  if (isConfiguredCredential(credential)) {
    return {
      connected: true,
      source: 'auth-file',
      credentialType: credential.type === 'oauth' ? 'oauth' : 'api-key',
    }
  }

  if (await hasProviderModelsJsonConfig(providerId, getModelsPath(path.dirname(authPath)))) {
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

function providerApiKeyEnvVars(providerId: InferenceProviderId): readonly string[] {
  return getInferenceProviderDefinition(providerId).envVars ?? []
}

export async function readProviderApiKey(
  providerId: InferenceProviderId,
  authPath = getAuthPath(),
): Promise<ProviderApiKeyResolution | null> {
  const auth = await readAuthFile(authPath)
  const credential = auth[providerId]
  if (credential?.type === 'api_key' && typeof credential.key === 'string') {
    const apiKey = credential.key.trim()
    if (apiKey) return { apiKey, source: 'auth-file' }
  }

  const modelsPath = getModelsPath(path.dirname(authPath))
  try {
    const providerConfig = await readProviderModelsConfig(providerId, modelsPath)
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

export async function getProviderCredentialAuthStatus(
  providerId: InferenceProviderId,
  credentialType: Exclude<ProviderCredentialType, 'ambient' | 'none'>,
  authPath = getAuthPath(),
): Promise<ProviderAuthStatus> {
  const auth = await readAuthFile(authPath)
  const credential = auth[providerId]

  if (credentialType === 'oauth') {
    if (isOAuthCredential(credential)) {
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

  if (await hasProviderModelsJsonConfig(providerId, getModelsPath(path.dirname(authPath)))) {
    return { connected: true, source: 'models-json', credentialType: 'api-key' }
  }

  if (await hasConfiguredProviderCredentialEnv(providerId, 'api-key')) {
    return { connected: true, source: 'environment', credentialType: 'api-key' }
  }

  return { connected: false, source: 'none', credentialType: 'none' }
}
