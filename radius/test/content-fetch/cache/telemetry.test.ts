import test from 'node:test'
import assert from 'node:assert/strict'

import {
  ContentFetchCache,
} from '../../../src/main/lib/content-fetch/content-fetch-cache.ts'
import {
  resetTelemetrySink,
  setTelemetrySink,
  type TelemetryEvent,
} from '../../../src/main/lib/content-fetch/telemetry.ts'
import {
  fetchTabAttachment,
  setRendererTransport,
} from '../../../src/main/lib/content-fetch/content-fetch-controller.ts'
import type { ExtractRequest, ExtractResponse } from '../../../src/shared/content-fetch/tab-attachment-contracts.ts'

const FRESH = {
  methods: ['x'],
  conversionStrategy: 'convertHTMLToMarkdown' as const,
  urlTransformHash: 'h',
  linkStyle: 'inline' as const,
  webContent: 'body',
  prefetchExpiry: Date.now() + 60_000,
  maxRefreshPeriod: 60_000,
  maxAliveRefreshPeriod: 600_000,
}

test('cache emits cache_hit / cache_miss telemetry events', () => {
  const events: TelemetryEvent[] = []
  setTelemetrySink((e) => events.push(e))
  const cache = new ContentFetchCache()
  const key = { partition: 'p', urlTransformHash: 'h', conversionStrategy: 'convertHTMLToMarkdown' as const }

  cache.get(key) // miss
  cache.set(key, FRESH)
  cache.get(key) // hit

  const names = events.map((e) => e.name)
  assert.ok(names.includes('inspector.tab-context.cache_miss'), `events=${names.join(',')}`)
  assert.ok(names.includes('inspector.tab-context.cache_hit'), `events=${names.join(',')}`)
  resetTelemetrySink()
})

// These events go to Sentry logs and metrics. Each test below drives a
// production path with a page URL, in the error text too, and checks that no
// captured event names the page.
const PRIVATE_PAGE = /private-(?:ok|fail|blocked)\.example|account\/42|session=abc/

function pageTransport(failingHost: string) {
  return async (request: ExtractRequest): Promise<ExtractResponse> => {
    const url = request.tabId.replace(/^fwc:/, '')
    if (url.includes(failingHost)) {
      return { ok: false, requestId: request.requestId, tabId: request.tabId, code: 'tabClosedDuringFetch', message: `Tab closed while reading ${url}` }
    }
    return {
      ok: true, requestId: request.requestId, tabId: request.tabId, url, title: 'Account',
      payload: 'Balance', payloadKind: 'markdown', payloadBytes: 7,
      conversionStrategy: 'convertHTMLToMarkdown', linkStyle: 'inline', durationMs: 3,
    }
  }
}

test('fetchTabAttachment telemetry does not name the page on success or failure', async () => {
  const events: TelemetryEvent[] = []
  setTelemetrySink((e) => events.push(e))
  setRendererTransport(pageTransport('private-fail.example'))
  try {
    const okUrl = 'https://private-ok.example/account/42?session=abc'
    await fetchTabAttachment(
      { kind: 'browser-tab', tabId: okUrl, tabIds: [okUrl], url: okUrl },
      { source: 'user-attached-tab', callSource: 'chat' },
    )
    const failUrl = 'https://private-fail.example/account/42?session=abc'
    await assert.rejects(
      fetchTabAttachment(
        { kind: 'browser-tab', tabId: failUrl, tabIds: [failUrl], url: failUrl },
        { source: 'user-attached-tab', callSource: 'chat' },
      ),
      (error: Error) => error.message.includes(failUrl),
    )

    const fetch = events.find((e) => e.name === 'inspector.tab-context.fetch')
    assert.ok(fetch, `events=${events.map((e) => e.name).join(',')}`)
    assert.deepEqual(Object.keys(fetch.attributes ?? {}).sort(), ['bytes', 'elapsedMs', 'extractor', 'methods'])
    const failed = events.find((e) => e.name === 'inspector.tab-context.error.tabClosedDuringFetch')
    assert.ok(failed, `events=${events.map((e) => e.name).join(',')}`)
    assert.deepEqual(failed.attributes, { extractor: 'generic' })
    assert.doesNotMatch(JSON.stringify(events), PRIVATE_PAGE)
  } finally {
    setRendererTransport(null)
    resetTelemetrySink()
  }
})

test('default telemetry sink is a no-op without explicit TAB_CONTEXT_LIVE_LOG', async () => {
  resetTelemetrySink()
  const { tabContextDebugLog } = await import('../../../src/main/lib/content-fetch/debug-log.ts')
  assert.equal(tabContextDebugLog.path, '')

  const cache = new ContentFetchCache()
  const key = { partition: 'p-default', urlTransformHash: 'hh', conversionStrategy: 'convertHTMLToMarkdown' as const }
  cache.set(key, FRESH)
  cache.get(key) // hit
})
