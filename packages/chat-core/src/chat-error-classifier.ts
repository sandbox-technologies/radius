import { isImageCountLimitError } from './agent-error'

// Inlined from inspector/app/lib/utils/error-detection so chat-core doesn't
// have to depend on app-only utilities.
const CREDITS_EXHAUSTED_KEYWORDS = [
  'run out of credits',
  'out of credits',
  'credits exhausted',
  'no credits remaining',
  'upgrade your plan',
  'insufficient balance',
  'insufficient_balance',
  'insufficient quota',
  'insufficient_quota',
  'quota exceeded',
  'payment required',
  'billing hard limit',
] as const

function isCreditsExhaustedError(message: string): boolean {
  const lower = message.toLowerCase()
  return CREDITS_EXHAUSTED_KEYWORDS.some((keyword) => lower.includes(keyword))
}

export type ChatErrorCategory =
  | 'provider_outage'
  | 'network_error'
  | 'inspector_outage'
  | 'credits_exhausted'
  | 'claude_code_beta_headers'
  | 'image_limit'
  | 'model_unavailable'

export interface ClassifiedChatError {
  category: ChatErrorCategory
  title: string
  description: string
  retryable: boolean
  autoRetry: boolean
  autoRetryMaxAttempts: number
  retryDelayMs: number
  provider?: string
}

const NETWORK_ERROR_PATTERNS = [
  /Failed to fetch/i,
  /ERR_NETWORK/i,
  /ERR_INTERNET_DISCONNECTED/i,
  /net::ERR_/i,
  /NetworkError/i,
  /ECONNREFUSED/i,
  /ECONNRESET/i,
  /ENOTFOUND/i,
  /ETIMEDOUT/i,
  /network\s*request\s*failed/i,
  /fetch\s*failed/i,
]

const PROVIDER_EVENT_PATTERNS = [
  /^Provider request failed:/i,
  /^Provider stream disconnected\b/i,
  /^Inference provider\b/i,
  /^The inference provider\b/i,
  /^No API key for provider:/i,
] as const

const PROVIDER_OUTAGE_PATTERNS = [
  /^Provider stream disconnected\b/i,
  /^Inference provider\b/i,
  /^The inference provider\b/i,
  /overloaded/i,
  /\b529\b/,
  /\b503\b.*(?:anthropic|claude|openai|cerebras)/i,
  /(?:anthropic|claude|openai|cerebras).*\b503\b/i,
  /capacity/i,
  /model.*unavailable/i,
  /too many requests/i,
  /rate.limit/i,
  /server_error.*anthropic/i,
  /anthropic.*server_error/i,
  /anthropic.*overloaded/i,
  /claude.*overloaded/i,
  /openai.*overloaded/i,
  /cerebras.*overloaded/i,
  /upstream.*timeout/i,
  /model is currently/i,
  /APIError:\s*Internal server error/i,
  /UnknownError:\s*AI_TypeValidationError/i,
  /Encountered a server error/i,
  /server error.*please try again/i,
]

const HTTP_STATUS_PATTERN = /HTTP (\d{3}):/
const PROVIDER_REQUEST_STATUS_PATTERN = /^Provider request failed:\s*(\d{3})\b/i
const SESSION_STATUS_PATTERN = /\[status:(\d{3})\]/

function isOffline(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean' && !navigator.onLine
}

function extractHttpStatus(message: string): number | null {
  const match =
    message.match(HTTP_STATUS_PATTERN) ||
    message.match(PROVIDER_REQUEST_STATUS_PATTERN) ||
    message.match(SESSION_STATUS_PATTERN)
  return match ? parseInt(match[1], 10) : null
}

function isNonRetryable(message: string): boolean {
  return /\[non-retryable\]/.test(message)
}

function isClaudeCodeBetaHeadersUnsupported(message: string): boolean {
  const isBadRequest = /(?:API Error:\s*400|HTTP 400:|\[status:400\])/i.test(message)
  return isBadRequest
    && /HIPAA-regulated organizations/i.test(message)
    && /\bcontext_management\b/i.test(message)
}

// Codex sends this when the ChatGPT plan doesn't include the model, or when the
// bundled Codex is too old for it. Sending the same model again fails the same
// way, so the user has to pick another model.
function isModelUnavailableError(message: string): boolean {
  return /\bmodel is not supported when using Codex with a ChatGPT account\b/i.test(message)
}

function matchesAny(message: string, patterns: RegExp[]): boolean {
  return patterns.some(p => p.test(message))
}

const PROVIDER_OUTAGE: ClassifiedChatError = {
  category: 'provider_outage',
  title: 'AI provider is temporarily unavailable',
  description: 'The AI service is experiencing high demand. Retrying automatically...',
  retryable: true,
  autoRetry: true,
  autoRetryMaxAttempts: 3,
  retryDelayMs: 3000,
}

const CLIENT_ERROR: ClassifiedChatError = {
  category: 'inspector_outage',
  title: 'Request failed',
  description: 'The AI provider rejected the request. Please check your input and try again.',
  retryable: true,
  autoRetry: false,
  autoRetryMaxAttempts: 0,
  retryDelayMs: 0,
}

function extractProvider(message: string): string | undefined {
  const match = message.match(/\[provider:([^\]]+)\]/)
  return match?.[1] || undefined
}

function hasProviderPrefix(message: string): boolean {
  return /\[provider:/.test(message) || PROVIDER_EVENT_PATTERNS.some((pattern) => pattern.test(message.trim()))
}

export function classifyChatError(error: Error): ClassifiedChatError {
  const message = error.message || ''
  const provider = extractProvider(message)

  if (isImageCountLimitError(error)) {
    return { ...CLIENT_ERROR, category: 'image_limit', provider }
  }

  if (isModelUnavailableError(message)) {
    return {
      category: 'model_unavailable',
      title: 'Model unavailable',
      description: "This model isn't available. Choose another model.",
      retryable: false,
      autoRetry: false,
      autoRetryMaxAttempts: 0,
      retryDelayMs: 0,
      provider,
    }
  }

  if (isCreditsExhaustedError(message)) {
    return {
      category: 'credits_exhausted',
      title: 'Credits exhausted',
      description: 'Your credits have been exhausted.',
      retryable: false,
      autoRetry: false,
      autoRetryMaxAttempts: 0,
      retryDelayMs: 0,
      provider,
    }
  }

  if (isOffline() || matchesAny(message, NETWORK_ERROR_PATTERNS)) {
    return {
      category: 'network_error',
      title: 'Connection lost',
      description: 'You appear to be offline. Check your internet connection and try again.',
      retryable: true,
      autoRetry: false,
      autoRetryMaxAttempts: 1,
      retryDelayMs: 0,
      provider,
    }
  }

  if (isClaudeCodeBetaHeadersUnsupported(message)) {
    return {
      category: 'claude_code_beta_headers',
      title: 'Claude Code beta features are unavailable',
      description: 'This Anthropic organization does not allow the beta features requested by Claude Code.',
      retryable: true,
      autoRetry: false,
      autoRetryMaxAttempts: 0,
      retryDelayMs: 0,
      provider,
    }
  }

  // Non-retryable errors from the upstream API (e.g. 400 Bad Request with invalid
  // image data) should never auto-retry — they'll fail the same way every time.
  if (isNonRetryable(message)) {
    return { ...CLIENT_ERROR, provider }
  }

  if (matchesAny(message, PROVIDER_OUTAGE_PATTERNS)) {
    return { ...PROVIDER_OUTAGE, provider }
  }

  const httpStatus = extractHttpStatus(message)
  const isProvider = hasProviderPrefix(message)

  if (httpStatus && httpStatus >= 500) {
    if (httpStatus === 529 || httpStatus === 503 || isProvider) {
      return { ...PROVIDER_OUTAGE, provider }
    }

    return {
      category: 'inspector_outage',
      title: 'Something went wrong',
      description: 'Radius is having trouble processing your request. Our team has been notified.',
      retryable: true,
      autoRetry: false,
      autoRetryMaxAttempts: 0,
      retryDelayMs: 10000,
      provider,
    }
  }

  // 4xx errors from upstream API — client errors that won't resolve on retry
  if (httpStatus && httpStatus >= 400 && httpStatus < 500) {
    return { ...CLIENT_ERROR, provider }
  }

  if (isProvider && !httpStatus) {
    return { ...PROVIDER_OUTAGE, provider }
  }

  return {
    category: 'inspector_outage',
    title: 'Something went wrong',
    description: 'An unexpected error occurred. Please try again.',
    retryable: true,
    autoRetry: false,
    autoRetryMaxAttempts: 0,
    retryDelayMs: 5000,
    provider,
  }
}
