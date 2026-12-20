import type { WebContents } from 'electron'

import { getBrowserPageSession } from '../../page-session/index.ts'
import type { BrowserRunActionTraceRecorder } from '../action-trace.ts'
import {
  collectNetworkCapture,
  disableAndClearNetworkCapture,
  installAndConfigureNetworkCapture,
} from './network-page-hook.ts'
import { isRegExpLike } from '../locators/descriptors.ts'

export type NetworkFacadeOptions = {
  wc: WebContents
  recordAction?: BrowserRunActionTraceRecorder
}

const MAX_TIMEOUT_MS = 30_000
const DEFAULT_TIMEOUT_MS = 4_000
const MAX_ENTRIES = 200

const INSTALL_AND_CONFIGURE_SOURCE = `(${installAndConfigureNetworkCapture.toString()})`
const COLLECT_SOURCE = `(${collectNetworkCapture.toString()})`
const DISABLE_AND_CLEAR_SOURCE = `(${disableAndClearNetworkCapture.toString()})`

function normalizePatterns(urlPattern: unknown): string[] {
  if (urlPattern == null) return []
  const list = Array.isArray(urlPattern) ? urlPattern : [urlPattern]
  return list
    .map((value) => (isRegExpLike(value) ? value.source : String(value)))
    .filter((value) => value.length > 0)
}

function clampNetworkTimeout(value: unknown): number {
  const candidate = typeof value === 'number' && Number.isFinite(value) ? value : DEFAULT_TIMEOUT_MS
  return Math.max(0, Math.min(candidate, MAX_TIMEOUT_MS))
}

/**
 * `tab.network` — a small response-capture surface that replaces the missing
 * Playwright `page.on('response')` / `route` event APIs (whose listener
 * lifecycle does not fit the cell model). Use `startCapture` then act, then
 * `collect`, or `captureResponses` for a one-shot timed window.
 */
export function createNetworkFacade(options: NetworkFacadeOptions): Record<string, unknown> {
  const { wc } = options

  const startCapture = async (input: { urlPattern?: unknown; max?: number } = {}) => {
    const patterns = normalizePatterns(input.urlPattern)
    const max = typeof input.max === 'number' && Number.isFinite(input.max)
      ? Math.max(1, Math.min(Math.round(input.max), MAX_ENTRIES))
      : MAX_ENTRIES
    const result = await getBrowserPageSession(wc).evaluatePageFunction(
      `${INSTALL_AND_CONFIGURE_SOURCE}(${JSON.stringify(patterns)}, ${max})`,
      [],
      { world: 'main', readonly: false },
    )
    await options.recordAction?.({ action: 'QUERY', source: 'tab.network.startCapture', ok: true, target: patterns.join(', ') || '(all)' })
    return result
  }

  const collect = async (input: { clear?: boolean } = {}) => {
    const result = await getBrowserPageSession(wc).evaluatePageFunction(
      `${COLLECT_SOURCE}(${input.clear === false ? 'false' : 'true'})`,
      [],
      { world: 'main', readonly: false },
    )
    return Array.isArray(result) ? result : []
  }

  const stop = async () => {
    return getBrowserPageSession(wc).evaluatePageFunction(`${DISABLE_AND_CLEAR_SOURCE}()`, [], { world: 'main', readonly: false })
  }

  const captureResponses = async (input: { urlPattern?: unknown; timeoutMs?: number; max?: number } = {}) => {
    await startCapture(input)
    await new Promise((resolve) => setTimeout(resolve, clampNetworkTimeout(input.timeoutMs)))
    const entries = await collect({ clear: true })
    await stop()
    return entries
  }

  return { startCapture, collect, stop, captureResponses }
}
