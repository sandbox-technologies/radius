import test from 'node:test'
import assert from 'node:assert/strict'

import { notionFetcher } from '../../../src/main/lib/content-fetch/fetchers/notion.ts'
import { recordContentFetch } from '../../../src/main/lib/content-fetch/fetchers/telemetry.ts'
import { setExecInTabForTesting } from '../../../src/main/lib/content-fetch/fetchers/webcontents-exec.ts'

function makeContext() {
  return {
    descriptor: {
      kind: 'browser-tab' as const,
      tabId: '42',
      tabIds: ['42'],
      url: 'https://www.notion.so/Test-Page-123',
      title: 'Notion page',
    },
    url: new URL('https://www.notion.so/Test-Page-123'),
    signal: new AbortController().signal,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    session: {} as any,
    log: {},
    telemetry: recordContentFetch,
    options: {},
  }
}

function stubExecInTab(result: unknown): string[] {
  const calls: string[] = []
  setExecInTabForTesting(async <T>(_tabId, code) => {
    calls.push(code)
    return JSON.stringify(result) as T
  })
  return calls
}

test.afterEach(() => {
  setExecInTabForTesting(null)
})

test('notionFetcher returns markdown for page content and tables', async () => {
  stubExecInTab({
    ok: true,
    page: 'Project brief\nStatus: Active',
    tables: ['| Name | Owner |\n| --- | --- |\n| Alpha | Mira |'],
    hadAnalyticsTab: true,
  })

  const result = await notionFetcher.fetch(makeContext())

  assert.equal(result.ok, true)
  assert.equal(result.ok && result.method, 'dom-xpath')
  assert.equal(
    result.ok ? result.content.markdown : '',
    '# Notion Page\n\nProject brief\nStatus: Active\n\n### Table 1\n\n| Name | Owner |\n| --- | --- |\n| Alpha | Mira |',
  )
})

test('notionFetcher extracts page content when analytics tab is absent', async () => {
  stubExecInTab({
    ok: true,
    page: 'Shared public page',
    tables: [],
    hadAnalyticsTab: false,
  })

  const result = await notionFetcher.fetch(makeContext())

  assert.equal(result.ok, true)
  assert.equal(result.ok && result.method, 'dom-xpath')
  assert.equal(result.ok ? result.content.markdown : '', '# Notion Page\n\nShared public page')
})

test('notionFetcher maps page-side errors to content fetch errors', async () => {
  stubExecInTab({
    ok: false,
    category: 'NOT_FOUND',
    message: 'Notion page content not found',
    isBenign: true,
  })

  const result = await notionFetcher.fetch(makeContext())

  assert.equal(result.ok, false)
  assert.equal(result.ok ? undefined : result.error.category, 'NOT_FOUND')
  assert.equal(result.ok ? undefined : result.error.message, 'Notion page content not found')
  assert.equal(result.ok ? undefined : result.error.integrationName, 'notion')
  assert.equal(result.ok ? undefined : result.error.method, 'dom-xpath')
  assert.equal(result.ok ? undefined : result.error.isBenign, true)
})
