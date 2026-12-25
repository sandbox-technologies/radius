// `ContentFetcher` contract for the ported electron-dev fetchers.
//
// Fetchers return formatted markdown directly inside
// `ContentFetchResult.content`, plus the raw JSON the page script produced
// (so callers can re-format if they want).

import type { Session } from 'electron'
import type { BrowserTabAttachmentDescriptor } from '@inspector/contracts'

import type { ContentFetchError } from './errors.ts'
import type { ContentFetchEvent } from './telemetry.ts'

export type { BrowserTabAttachmentDescriptor }

export interface ContentFetcher {
  name: string
  version: string
  match(url: URL, descriptor: BrowserTabAttachmentDescriptor): boolean
  fetch(ctx: ContentFetchContext): Promise<ContentFetchResult>
}

export interface ContentFetchLogger {
  debug?: (...args: unknown[]) => void
  warn?: (...args: unknown[]) => void
  error?: (...args: unknown[]) => void
}

export type ContentFetchContext = {
  descriptor: BrowserTabAttachmentDescriptor
  url: URL
  signal: AbortSignal
  session: Session
  log: ContentFetchLogger
  telemetry: (event: ContentFetchEvent) => void
  options: ContentFetchOptions
}

export type ContentFetchOptions = {
  timeoutMs?: number
  maxBytes?: number
}

export type ContentFetchResult =
  | {
      ok: true
      content: {
        markdown: string
        raw?: string
        mediaType?: string
      }
      method: string
      truncated?: boolean
    }
  | {
      ok: false
      error: ContentFetchError
    }
