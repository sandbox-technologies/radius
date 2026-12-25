import { describe, it, expect, afterEach } from 'vitest'
import { classifyChatError } from '../chat-error-classifier'

function makeError(message: string): Error {
  return new Error(message)
}

function setOnlineStatus(online: boolean) {
  Object.defineProperty(globalThis, 'navigator', {
    value: { onLine: online },
    configurable: true,
    writable: true,
  })
}

function clearNavigator() {
  // Restore to undefined (Node default) by deleting the property
  if ('navigator' in globalThis) {
    delete (globalThis as any).navigator
  }
}

describe('classifyChatError', () => {
  afterEach(() => {
    clearNavigator()
  })

  // -------------------------------------------------------------------------
  // Network errors
  // -------------------------------------------------------------------------

  describe('network_error', () => {
    const networkMessages = [
      'TypeError: Failed to fetch',
      'net::ERR_NETWORK_CHANGED',
      'net::ERR_INTERNET_DISCONNECTED',
      'net::ERR_NAME_NOT_RESOLVED',
      'NetworkError when attempting to fetch resource',
      'ECONNREFUSED',
      'ECONNRESET',
      'ENOTFOUND',
      'ETIMEDOUT',
      'network request failed',
      'fetch failed',
    ]

    for (const msg of networkMessages) {
      it(`classifies "${msg}" as network_error`, () => {
        const result = classifyChatError(makeError(msg))
        expect(result.category).toBe('network_error')
        expect(result.retryable).toBe(true)
        expect(result.autoRetry).toBe(false)
      })
    }

    it('classifies as network_error when navigator.onLine is false', () => {
      setOnlineStatus(false)

      const result = classifyChatError(makeError('some generic error'))
      expect(result.category).toBe('network_error')
    })

    it('does not classify as network when navigator.onLine is true', () => {
      setOnlineStatus(true)

      const result = classifyChatError(makeError('some generic error'))
      expect(result.category).not.toBe('network_error')
    })
  })

  // -------------------------------------------------------------------------
  // Provider outage
  // -------------------------------------------------------------------------

  describe('provider_outage', () => {
    const providerMessages = [
      'model overloaded',
      'HTTP 529: Service Unavailable',
      'capacity exceeded',
      'model unavailable',
      'too many requests',
      'rate limit exceeded',
      '[provider:Claude] something went wrong',
      'anthropic server_error',
      'claude overloaded please retry',
      'openai overloaded',
      'cerebras overloaded',
      'upstream timeout',
      'model is currently overloaded',
    ]

    for (const msg of providerMessages) {
      it(`classifies "${msg}" as provider_outage`, () => {
        const result = classifyChatError(makeError(msg))
        expect(result.category).toBe('provider_outage')
        expect(result.retryable).toBe(true)
        expect(result.autoRetry).toBe(true)
        expect(result.autoRetryMaxAttempts).toBe(3)
      })
    }

    it('classifies HTTP 529 status as provider_outage', () => {
      const result = classifyChatError(makeError('HTTP 529: Overloaded'))
      expect(result.category).toBe('provider_outage')
    })

    it('classifies HTTP 503 status as provider_outage', () => {
      const result = classifyChatError(makeError('HTTP 503: Service Unavailable'))
      expect(result.category).toBe('provider_outage')
    })

    it('classifies "APIError: Internal server error" as provider_outage', () => {
      const result = classifyChatError(makeError('APIError: Internal server error'))
      expect(result.category).toBe('provider_outage')
      expect(result.autoRetry).toBe(true)
    })

    it('classifies "UnknownError: AI_TypeValidationError" as provider_outage', () => {
      const result = classifyChatError(makeError('UnknownError: AI_TypeValidationError: Type validation failed'))
      expect(result.category).toBe('provider_outage')
      expect(result.autoRetry).toBe(true)
    })

    it('classifies "Encountered a server error, please try again" as provider_outage', () => {
      const result = classifyChatError(makeError('Encountered a server error, please try again'))
      expect(result.category).toBe('provider_outage')
      expect(result.autoRetry).toBe(true)
    })

    it('classifies Pi provider stream errors as provider_outage', () => {
      const result = classifyChatError(makeError('Provider stream disconnected before completion'))
      expect(result.category).toBe('provider_outage')
      expect(result.autoRetry).toBe(true)
    })

    it('classifies Pi provider 5xx request failures as provider_outage', () => {
      const result = classifyChatError(makeError('Provider request failed: 503 Service Unavailable'))
      expect(result.category).toBe('provider_outage')
      expect(result.autoRetry).toBe(true)
    })
  })

  // -------------------------------------------------------------------------
  // Credits exhausted
  // -------------------------------------------------------------------------

  describe('credits_exhausted', () => {
    const creditsMessages = [
      'Credit limit reached. Please upgrade your plan to continue.',
      'You have run out of credits',
      'Your credits exhausted',
      'No credits remaining',
      'out of credits — upgrade your plan',
      'Provider request failed: 402 Insufficient Balance',
      'Provider request failed: insufficient_quota',
      'Provider request failed: payment required',
    ]

    for (const msg of creditsMessages) {
      it(`classifies "${msg}" as credits_exhausted`, () => {
        const result = classifyChatError(makeError(msg))
        expect(result.category).toBe('credits_exhausted')
        expect(result.retryable).toBe(false)
        expect(result.autoRetry).toBe(false)
      })
    }

    it('credits_exhausted takes priority over provider_outage patterns', () => {
      const result = classifyChatError(makeError('rate limit: out of credits'))
      expect(result.category).toBe('credits_exhausted')
    })
  })

  // -------------------------------------------------------------------------
  // Radius outage
  // -------------------------------------------------------------------------

  describe('inspector_outage', () => {
    it('classifies HTTP 500 as inspector_outage', () => {
      const result = classifyChatError(makeError('HTTP 500: Internal Server Error'))
      expect(result.category).toBe('inspector_outage')
      expect(result.retryable).toBe(true)
      expect(result.autoRetry).toBe(false)
    })

    it('classifies HTTP 502 as inspector_outage', () => {
      const result = classifyChatError(makeError('HTTP 502: Bad Gateway'))
      expect(result.category).toBe('inspector_outage')
    })

    it('classifies HTTP 504 as inspector_outage', () => {
      const result = classifyChatError(makeError('HTTP 504: Gateway Timeout'))
      expect(result.category).toBe('inspector_outage')
    })

    it('classifies unknown errors as inspector_outage', () => {
      const result = classifyChatError(makeError('Something completely unexpected'))
      expect(result.category).toBe('inspector_outage')
      expect(result.retryable).toBe(true)
      expect(result.autoRetry).toBe(false)
    })
  })

  // -------------------------------------------------------------------------
  // Non-retryable / 4xx errors
  // -------------------------------------------------------------------------

  describe('non-retryable and 4xx errors', () => {
    it('classifies the HIPAA context_management rejection as a Claude Code beta-header error', () => {
      const result = classifyChatError(makeError(
        '[non-retryable] [status:400] API Error: 400 The requested features are not available for HIPAA-regulated organizations without Zero Data Retention: context_management.',
      ))
      expect(result.category).toBe('claude_code_beta_headers')
      expect(result.retryable).toBe(true)
      expect(result.autoRetry).toBe(false)
      expect(result.retryDelayMs).toBe(0)
    })

    it('classifies [non-retryable] errors as inspector_outage with no auto-retry', () => {
      const result = classifyChatError(makeError('[non-retryable] [status:400] APIError: image cannot be empty'))
      expect(result.category).toBe('inspector_outage')
      expect(result.title).toBe('Request failed')
      expect(result.autoRetry).toBe(false)
      expect(result.retryDelayMs).toBe(0)
    })

    it('classifies [status:400] as inspector_outage with no auto-retry', () => {
      const result = classifyChatError(makeError('[status:400] APIError: invalid input'))
      expect(result.category).toBe('inspector_outage')
      expect(result.autoRetry).toBe(false)
      expect(result.retryDelayMs).toBe(0)
    })

    it('classifies [status:422] as inspector_outage', () => {
      const result = classifyChatError(makeError('[status:422] Validation error'))
      expect(result.category).toBe('inspector_outage')
      expect(result.autoRetry).toBe(false)
    })

    it('classifies [status:500] with provider outage pattern as provider_outage', () => {
      const result = classifyChatError(makeError('[status:500] APIError: Internal server error'))
      expect(result.category).toBe('provider_outage')
      expect(result.autoRetry).toBe(true)
    })

    it('[non-retryable] takes priority over provider_outage patterns', () => {
      const result = classifyChatError(makeError('[non-retryable] [status:500] APIError: Internal server error'))
      expect(result.category).toBe('inspector_outage')
      expect(result.title).toBe('Request failed')
      expect(result.autoRetry).toBe(false)
    })
  })

  // -------------------------------------------------------------------------
  // Priority: credits_exhausted > network > provider > inspector
  // -------------------------------------------------------------------------

  describe('model_unavailable', () => {
    const CODEX_MESSAGE = "The 'gpt-6.2-sol' model is not supported when using Codex with a ChatGPT account."

    it('classifies the Codex unsupported-model error as non-retryable', () => {
      const result = classifyChatError(makeError(CODEX_MESSAGE))
      expect(result.retryable).toBe(false)
      expect(result.autoRetry).toBe(false)
      expect(result.autoRetryMaxAttempts).toBe(0)
      expect(result.category).toBe('model_unavailable')
      expect(result.title).toBe('Model unavailable')
      expect(result.description).toBe("This model isn't available. Choose another model.")
    })

    it('wins over the provider-outage fallback when the message has a provider prefix', () => {
      const result = classifyChatError(makeError(`[provider:codex] ${CODEX_MESSAGE}`))
      expect(result.category).toBe('model_unavailable')
      expect(result.provider).toBe('codex')
    })

    it('wins over the 4xx client-error path when Codex reports a status', () => {
      const result = classifyChatError(makeError(`HTTP 400: ${CODEX_MESSAGE}`))
      expect(result.category).toBe('model_unavailable')
    })

    it('does not match other "not supported" errors', () => {
      const result = classifyChatError(makeError('Image input is not supported by this model.'))
      expect(result.category).not.toBe('model_unavailable')
    })
  })

  describe('classification priority', () => {
    it('credits_exhausted takes priority over network errors', () => {
      const result = classifyChatError(makeError('Failed to fetch: upgrade your plan'))
      expect(result.category).toBe('credits_exhausted')
    })

    it('network errors take priority over provider patterns', () => {
      const result = classifyChatError(makeError('Failed to fetch: overloaded'))
      expect(result.category).toBe('network_error')
    })

    it('offline status takes priority over provider patterns', () => {
      setOnlineStatus(false)

      const result = classifyChatError(makeError('HTTP 500: Internal Server Error'))
      expect(result.category).toBe('network_error')
    })
  })

  // -------------------------------------------------------------------------
  // Provider extraction
  // -------------------------------------------------------------------------

  describe('provider extraction', () => {
    it('extracts provider from [provider:X] prefix', () => {
      const result = classifyChatError(makeError('[provider:Radius Agent] APIError: Internal server error'))
      expect(result.provider).toBe('Radius Agent')
      expect(result.category).toBe('provider_outage')
    })

    it('extracts Claude provider', () => {
      const result = classifyChatError(makeError('[provider:Claude] overloaded'))
      expect(result.provider).toBe('Claude')
    })

    it('extracts Codex provider', () => {
      const result = classifyChatError(makeError('[provider:Codex] something went wrong'))
      expect(result.provider).toBe('Codex')
    })

    it('returns undefined provider when no prefix', () => {
      const result = classifyChatError(makeError('overloaded'))
      expect(result.provider).toBeUndefined()
    })
  })

  // -------------------------------------------------------------------------
  // Output shape
  // -------------------------------------------------------------------------

  describe('output shape', () => {
    it('returns all expected fields', () => {
      const result = classifyChatError(makeError('test'))
      expect(result).toHaveProperty('category')
      expect(result).toHaveProperty('title')
      expect(result).toHaveProperty('description')
      expect(result).toHaveProperty('retryable')
      expect(result).toHaveProperty('autoRetry')
      expect(result).toHaveProperty('autoRetryMaxAttempts')
      expect(result).toHaveProperty('retryDelayMs')
    })

    it('title and description are non-empty strings', () => {
      const messages = ['Failed to fetch', 'model overloaded', 'HTTP 500: error']

      for (const msg of messages) {
        const result = classifyChatError(makeError(msg))
        expect(result.title.length).toBeGreaterThan(0)
        expect(result.description.length).toBeGreaterThan(0)
      }
    })
  })
})
