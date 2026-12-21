import { createHash, randomBytes } from 'node:crypto'
import {
  INFERENCE_OPENAI_CODEX_CLIENT_ID,
  INFERENCE_OPENAI_CODEX_AUTHORIZE_URL,
  INFERENCE_OPENAI_CODEX_SCOPE,
  INFERENCE_ANTHROPIC_CLIENT_ID,
  INFERENCE_ANTHROPIC_AUTHORIZE_URL,
  INFERENCE_ANTHROPIC_SCOPE,
} from './oauth-provider'

export type OpenAICodexCallbackResult =
  | { type: 'code'; code: string }
  | { type: 'id_token'; idToken: string }

export type AnthropicCallbackResult = {
  code: string
  state: string
}

function base64UrlEncode(buffer: Buffer): string {
  return buffer.toString('base64url')
}

export function createOpenAICodexState(): string {
  return randomBytes(16).toString('hex')
}

export async function createOpenAICodexAuthorizationFlow(
  state: string,
  redirectUri: string,
): Promise<{
  state: string
  verifier: string
  url: string
}> {
  const verifier = base64UrlEncode(randomBytes(32))
  const challenge = base64UrlEncode(createHash('sha256').update(verifier).digest())
  const url = new URL(INFERENCE_OPENAI_CODEX_AUTHORIZE_URL)

  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', INFERENCE_OPENAI_CODEX_CLIENT_ID)
  url.searchParams.set('redirect_uri', redirectUri)
  url.searchParams.set('scope', INFERENCE_OPENAI_CODEX_SCOPE)
  url.searchParams.set('code_challenge', challenge)
  url.searchParams.set('code_challenge_method', 'S256')
  url.searchParams.set('state', state)
  url.searchParams.set('id_token_add_organizations', 'true')
  url.searchParams.set('codex_cli_simplified_flow', 'true')
  url.searchParams.set('originator', 'pi')

  return { state, verifier, url: url.toString() }
}

export function parseOpenAICodexAuthorizationInput(
  input: string,
  expectedState?: string,
): OpenAICodexCallbackResult | null {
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

export async function createAnthropicAuthorizationFlow(
  state: string,
  redirectUri: string,
  scope: string = INFERENCE_ANTHROPIC_SCOPE,
): Promise<{
  state: string
  verifier: string
  url: string
}> {
  const verifier = state
  const challenge = base64UrlEncode(createHash('sha256').update(verifier).digest())
  const url = new URL(INFERENCE_ANTHROPIC_AUTHORIZE_URL)

  url.searchParams.set('code', 'true')
  url.searchParams.set('client_id', INFERENCE_ANTHROPIC_CLIENT_ID)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('redirect_uri', redirectUri)
  url.searchParams.set('scope', scope)
  url.searchParams.set('code_challenge', challenge)
  url.searchParams.set('code_challenge_method', 'S256')
  url.searchParams.set('state', state)

  return { state, verifier, url: url.toString() }
}

export function createAnthropicState(): string {
  return base64UrlEncode(randomBytes(32))
}

export function parseAnthropicAuthorizationInput(
  input: string,
  expectedState?: string,
): AnthropicCallbackResult | null {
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
