// Discriminated error type for the ported electron-dev `ContentFetcher`
// architecture. The fetchers (github, reddit, linkedin, notion) report
// failures as ContentFetchError + ContentFetchErrorCategory.

export type ContentFetchErrorCategory =
  | 'VALIDATION'
  | 'NETWORK'
  | 'NOT_FOUND'
  | 'PARSING'
  | 'TIMEOUT'
  | 'INTERNAL'

export class ContentFetchError extends Error {
  readonly category: ContentFetchErrorCategory
  readonly isBenign?: boolean
  override readonly cause?: unknown
  readonly integrationName?: string
  readonly method?: string

  constructor(
    category: ContentFetchErrorCategory,
    message: string,
    opts: {
      isBenign?: boolean
      cause?: unknown
      integrationName?: string
      method?: string
    } = {},
  ) {
    super(message)
    this.name = 'ContentFetchError'
    this.category = category
    this.isBenign = opts.isBenign
    this.cause = opts.cause
    this.integrationName = opts.integrationName
    this.method = opts.method
  }
}

type ErrorOpts = ConstructorParameters<typeof ContentFetchError>[2]

export function validationError(message: string, opts?: ErrorOpts): ContentFetchError {
  return new ContentFetchError('VALIDATION', message, opts)
}

export function networkError(message: string, opts?: ErrorOpts): ContentFetchError {
  return new ContentFetchError('NETWORK', message, opts)
}

export function notFoundError(message: string, opts?: ErrorOpts): ContentFetchError {
  return new ContentFetchError('NOT_FOUND', message, opts)
}

export function parsingError(message: string, opts?: ErrorOpts): ContentFetchError {
  return new ContentFetchError('PARSING', message, opts)
}

export function timeoutError(message: string, opts?: ErrorOpts): ContentFetchError {
  return new ContentFetchError('TIMEOUT', message, opts)
}
