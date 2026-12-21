export const INFERENCE_OPENAI_CODEX_PROVIDER_NAME = 'Codex account'
export const INFERENCE_ANTHROPIC_PROVIDER_ID = 'anthropic'
export const INFERENCE_ANTHROPIC_PROVIDER_NAME = 'Claude Code'
export const INFERENCE_OAUTH_TIMEOUT_MS = 5 * 60 * 1000
export const INFERENCE_OPENAI_CODEX_PREFERRED_CALLBACK_PORT = 1455
export const INFERENCE_OPENAI_CODEX_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann'
export const INFERENCE_OPENAI_CODEX_AUTHORIZE_URL = 'https://auth.openai.com/oauth/authorize'
export const INFERENCE_OPENAI_CODEX_TOKEN_URL = 'https://auth.openai.com/oauth/token'
export const INFERENCE_OPENAI_CODEX_SCOPE = 'openid profile email offline_access'
export const INFERENCE_OPENAI_CODEX_AUTH_CLAIM = 'https://api.openai.com/auth'
const INFERENCE_OPENAI_CODEX_LOG_PREFIX = '[browser-shell:provider-auth:openai-codex]'
export const INFERENCE_ANTHROPIC_CLIENT_ID = '9d1c250a-e61b-44d9-88ed-5944d1962f5e'
export const INFERENCE_ANTHROPIC_AUTHORIZE_URL = 'https://claude.com/cai/oauth/authorize'
export const INFERENCE_ANTHROPIC_TOKEN_URL = 'https://platform.claude.com/v1/oauth/token'
export const INFERENCE_ANTHROPIC_SCOPE = 'org:create_api_key user:profile user:inference user:sessions:claude_code user:mcp_servers user:file_upload'
const INFERENCE_ANTHROPIC_LOG_PREFIX = '[browser-shell:provider-auth:anthropic]'

type OpenAICodexLogDetails = Record<string, boolean | number | string | string[] | null | undefined>

export function openAICodexLog(message: string, details: OpenAICodexLogDetails = {}): void {
  console.info(`${INFERENCE_OPENAI_CODEX_LOG_PREFIX} ${message}`, JSON.stringify(details))
}

export function openAICodexWarn(message: string, details: OpenAICodexLogDetails = {}): void {
  console.warn(`${INFERENCE_OPENAI_CODEX_LOG_PREFIX} ${message}`, JSON.stringify(details))
}

export function anthropicLog(message: string, details: OpenAICodexLogDetails = {}): void {
  console.info(`${INFERENCE_ANTHROPIC_LOG_PREFIX} ${message}`, JSON.stringify(details))
}

export function anthropicWarn(message: string, details: OpenAICodexLogDetails = {}): void {
  console.warn(`${INFERENCE_ANTHROPIC_LOG_PREFIX} ${message}`, JSON.stringify(details))
}

export function describeOpenAICodexUrl(value: string): OpenAICodexLogDetails {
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

export function openAICodexErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
