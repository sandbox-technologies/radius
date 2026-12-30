import test from 'node:test'
import assert from 'node:assert/strict'

import type { Session } from 'electron'

import type { ExtractorContext } from '../../../src/main/lib/content-fetch/content-fetch-controller.ts'
import {
  getTabContextFlag,
  resetTabContextFlags,
  setTabContextFlag,
} from '../../../src/main/lib/content-fetch/feature-flags.ts'
import {
  __test as adapterTest,
  fetcherAsExtractor,
  setSessionResolverForTesting,
} from '../../../src/main/lib/content-fetch/fetchers/extractor-adapter.ts'
import { nextjsDevErrorsFetcher } from '../../../src/main/lib/content-fetch/fetchers/nextjs-dev-errors.ts'
import { recordContentFetch } from '../../../src/main/lib/content-fetch/fetchers/telemetry.ts'
import { setExecInTabForTesting } from '../../../src/main/lib/content-fetch/fetchers/webcontents-exec.ts'

function makeContext() {
  return {
    descriptor: {
      kind: 'browser-tab' as const,
      tabId: '42' as string | undefined,
      tabIds: ['42'],
      url: 'http://localhost:3000/checkout',
      title: 'Checkout',
    },
    url: new URL('http://localhost:3000/checkout'),
    signal: new AbortController().signal,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    session: {} as any,
    log: {},
    telemetry: recordContentFetch,
    options: {},
  }
}

function stubExecInTab(result: unknown): void {
  setExecInTabForTesting(async <T>() => (typeof result === 'string' ? result : JSON.stringify(result)) as T)
}

const descriptor = { kind: 'browser-tab' as const, tabId: '42', tabIds: ['42'], url: '', title: '' }

test.afterEach(() => {
  setExecInTabForTesting(null)
  setSessionResolverForTesting(null)
  resetTabContextFlags()
})

function makeExtractor() {
  return fetcherAsExtractor(nextjsDevErrorsFetcher, { featureFlagKey: 'tab-context-nextjs-dev-errors' })
}

test('nextjsDevErrorsFetcher.match accepts loopback hosts', () => {
  for (const url of [
    'http://localhost:3000/',
    'http://127.0.0.1:3000/',
    'http://[::1]:3000/',
    'http://app.localhost:3000/',
    'https://localhost:3000/',
  ]) {
    assert.equal(nextjsDevErrorsFetcher.match(new URL(url), descriptor), true, url)
  }
})

test('nextjsDevErrorsFetcher.match rejects non-loopback and look-alike hosts', () => {
  for (const url of [
    'http://192.168.1.10:3000/',
    'http://localhost.evil.com/',
    'http://evillocalhost/',
    'https://example.com/',
    'http://127.0.0.2:3000/',
    'file:///C:/x.html',
  ]) {
    assert.equal(nextjsDevErrorsFetcher.match(new URL(url), descriptor), false, url)
  }
})

// Page-script results captured from a real Next.js 16.5.3 dev overlay
// (Turbopack) on the pages named in each fixture's location.
const RUNTIME_ERROR = {
  ok: true,
  label: 'Runtime Error',
  message: 'Broken component threw during render',
  location: 'app/throw-render/page.tsx (3:9) @ Broken',
  codeFrame:
    "  1 | 'use client'\n  2 | function Broken(): never {\n> 3 |   throw new Error('Broken component threw during render')\n  4 | }\n  5 | export default function Page() {\n  6 |   return (",
  stack: ['Broken at app/throw-render/page.tsx (3:9)', 'Page at app/throw-render/page.tsx (9:7)'],
  stackTotal: 2,
  index: 1,
  total: 2,
}

const BUILD_ERROR = {
  ok: true,
  label: 'Build Error',
  message: "Expected '>', got '}'",
  location: './app/build-error/page.tsx (3:1)',
  codeFrame:
    "Error: Expected '>', got '}'\n  1 | export default function Page() {\n  2 |   return <main><h1>Checkout</h1></main\n> 3 | }\n    | ^\n  4 |\n\nParsing ecmascript source code failed",
  stack: [],
  stackTotal: 0,
  index: 1,
  total: 1,
}

const HYDRATION_ERROR = {
  ok: true,
  label: 'Recoverable Error',
  message:
    "Hydration failed because the server rendered text didn't match the client. As a result this tree will be regenerated on the client. This can happen if a SSR-ed Client Component used:",
  location: 'app/hydration-error/page.tsx (3:30) @ Page',
  codeFrame:
    "  1 | 'use client'\n  2 | export default function Page() {\n> 3 |   return <main><h1>Clock</h1><p>{typeof window === 'undefined' ? 'server render' : 'client render'}</p></main>\n  4 | }\n  5 |",
  stack: ['p at <anonymous>', 'Page at app/hydration-error/page.tsx (3:30)'],
  stackTotal: 2,
  index: 1,
  total: 1,
}

test('nextjsDevErrorsFetcher formats a runtime error with count, location, code frame and stack', async () => {
  stubExecInTab(RUNTIME_ERROR)

  const result = await nextjsDevErrorsFetcher.fetch(makeContext())

  assert.equal(result.ok, true)
  assert.equal(result.ok && result.method, 'dom-nextjs-overlay')
  assert.equal(
    result.ok ? result.content.markdown : '',
    [
      '# Next.js runtime error (1 of 2)',
      '',
      'Broken component threw during render',
      '',
      'Location: app/throw-render/page.tsx (3:9) @ Broken',
      '',
      '```text',
      "  1 | 'use client'",
      '  2 | function Broken(): never {',
      "> 3 |   throw new Error('Broken component threw during render')",
      '  4 | }',
      '  5 | export default function Page() {',
      '  6 |   return (',
      '```',
      '',
      '## Call stack',
      '',
      '- Broken at app/throw-render/page.tsx (3:9)',
      '- Page at app/throw-render/page.tsx (9:7)',
    ].join('\n'),
  )
})

test('nextjsDevErrorsFetcher formats a build error without a count or stack', async () => {
  stubExecInTab(BUILD_ERROR)

  const result = await nextjsDevErrorsFetcher.fetch(makeContext())

  assert.equal(
    result.ok ? result.content.markdown : '',
    [
      '# Next.js build error',
      '',
      "Expected '>', got '}'",
      '',
      'Location: ./app/build-error/page.tsx (3:1)',
      '',
      '```text',
      BUILD_ERROR.codeFrame,
      '```',
    ].join('\n'),
  )
})

test('nextjsDevErrorsFetcher returns the message for a hydration error', async () => {
  stubExecInTab(HYDRATION_ERROR)

  const result = await nextjsDevErrorsFetcher.fetch(makeContext())
  const markdown = result.ok ? result.content.markdown : ''

  assert.ok(markdown.startsWith('# Next.js recoverable error\n\nHydration failed because the server rendered text'))
  assert.ok(markdown.includes('- p at <anonymous>\n- Page at app/hydration-error/page.tsx (3:30)'))
})

test('nextjsDevErrorsFetcher uses a generic heading when the label is empty', async () => {
  stubExecInTab({ ok: true, label: '', message: 'Something broke', stack: [] })

  const result = await nextjsDevErrorsFetcher.fetch(makeContext())

  assert.equal(result.ok ? result.content.markdown : '', '# Next.js dev error\n\nSomething broke')
})

test('nextjsDevErrorsFetcher caps long messages, code frames and stacks', async () => {
  stubExecInTab({
    ok: true,
    label: 'Runtime Error',
    message: 'x'.repeat(5000),
    codeFrame: Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join('\n'),
    stack: Array.from({ length: 50 }, (_, i) => `frame${i + 1} (app/page.tsx ${i + 1}:1)`),
  })

  const result = await nextjsDevErrorsFetcher.fetch(makeContext())
  const markdown = result.ok ? result.content.markdown : ''

  assert.ok(markdown.includes(`${'x'.repeat(2000)}…`))
  assert.ok(!markdown.includes('x'.repeat(2001)))
  assert.ok(markdown.includes('line 20\n'))
  assert.ok(!markdown.includes('line 21'))
  assert.ok(markdown.includes('- frame10 (app/page.tsx 10:1)'))
  assert.ok(!markdown.includes('frame11'))
  assert.ok(markdown.endsWith('- … 40 more frames'))
})

test('nextjsDevErrorsFetcher counts hidden frames from the full stack, not the frames sent', async () => {
  stubExecInTab({
    ok: true,
    label: 'Runtime Error',
    message: 'deep stack',
    stack: Array.from({ length: 50 }, (_, i) => `frame${i + 1}`),
    stackTotal: 80,
  })

  const result = await nextjsDevErrorsFetcher.fetch(makeContext())

  assert.ok((result.ok ? result.content.markdown : '').endsWith('- … 70 more frames'))
})

test('nextjsDevErrorsFetcher says "1 more frame" for a single hidden frame', async () => {
  stubExecInTab({
    ok: true,
    label: 'Runtime Error',
    message: 'eleven frames',
    stack: Array.from({ length: 11 }, (_, i) => `frame${i + 1}`),
  })

  const result = await nextjsDevErrorsFetcher.fetch(makeContext())

  assert.ok((result.ok ? result.content.markdown : '').endsWith('- … 1 more frame'))
})

test('nextjsDevErrorsFetcher keeps the code fence intact when the source contains backticks', async () => {
  stubExecInTab({
    ok: true,
    label: 'Build Error',
    message: 'bad mdx',
    codeFrame: '> 2 | ```js\n  3 | const x = 1',
    stack: [],
  })

  const result = await nextjsDevErrorsFetcher.fetch(makeContext())

  assert.ok(
    (result.ok ? result.content.markdown : '').endsWith('````text\n> 2 | ```js\n  3 | const x = 1\n````'),
  )
})

test('nextjsDevErrorsFetcher does not split an emoji when it caps the message', async () => {
  stubExecInTab({ ok: true, label: 'Runtime Error', message: `${'x'.repeat(1999)}😀tail`, stack: [] })

  const result = await nextjsDevErrorsFetcher.fetch(makeContext())
  const markdown = result.ok ? result.content.markdown : ''

  assert.ok(markdown.includes(`${'x'.repeat(1999)}…`))
  assert.ok(!markdown.includes('\uD83D…'))
})

test('nextjsDevErrorsFetcher returns benign validation when no overlay is open', async () => {
  stubExecInTab({ ok: false, category: 'VALIDATION', message: 'No open Next.js error overlay', isBenign: true })

  const result = await nextjsDevErrorsFetcher.fetch(makeContext())

  assert.equal(result.ok, false)
  assert.equal(result.ok ? undefined : result.error.category, 'VALIDATION')
  assert.equal(result.ok ? undefined : result.error.isBenign, true)
})

test('nextjsDevErrorsFetcher returns a benign parsing error on malformed script output', async () => {
  stubExecInTab('not json')

  const result = await nextjsDevErrorsFetcher.fetch(makeContext())

  assert.equal(result.ok, false)
  assert.equal(result.ok ? undefined : result.error.category, 'PARSING')
  assert.equal(result.ok ? undefined : result.error.isBenign, true)
})

test('nextjsDevErrorsFetcher returns benign validation without a tab id', async () => {
  let called = false
  setExecInTabForTesting(async <T>() => {
    called = true
    return '' as T
  })

  const ctx = makeContext()
  ctx.descriptor.tabId = undefined
  ctx.descriptor.tabIds = []

  const result = await nextjsDevErrorsFetcher.fetch(ctx)

  assert.equal(result.ok, false)
  assert.equal(result.ok ? undefined : result.error.category, 'VALIDATION')
  assert.equal(result.ok ? undefined : result.error.isBenign, true)
  assert.equal(called, false)
})

test('tab-context-nextjs-dev-errors is on by default', () => {
  assert.equal(getTabContextFlag('tab-context-nextjs-dev-errors'), true)
})

test('the adapter routes loopback URLs to the fetcher and nothing else', () => {
  const extractor = makeExtractor()

  assert.equal(extractor.match('http://localhost:3000/'), adapterTest.FETCHER_PRIORITY)
  assert.equal(extractor.match('https://example.com/'), undefined)
})

test('turning the flag off disables the fetcher', () => {
  setTabContextFlag('tab-context-nextjs-dev-errors', false)

  assert.equal(makeExtractor().match('http://localhost:3000/'), undefined)
})

test('a page with no open overlay falls back to the generic reader', async () => {
  stubExecInTab({ ok: false, category: 'VALIDATION', message: 'No open Next.js error overlay', isBenign: true })
  setSessionResolverForTesting(() => ({}) as unknown as Session)
  const ctx: ExtractorContext = {
    descriptor: {
      kind: 'browser-tab',
      tabId: '42',
      tabIds: ['42'],
      url: 'http://localhost:3000/',
      title: 'Home',
    },
    options: { source: 'user-attached-tab', callSource: 'chat' },
    acquire: (async () => ({
      ok: true,
      requestId: 'test',
      tabId: '42',
      url: 'http://localhost:3000/',
      title: 'Home',
      payload: '# Home\n\nordinary page content',
      payloadKind: 'markdown',
      payloadBytes: 29,
      conversionStrategy: 'turndown',
      linkStyle: 'none',
      durationMs: 5,
    })) as unknown as ExtractorContext['acquire'],
  }

  const out = await makeExtractor().run(ctx)

  assert.ok(out.markdown.includes('ordinary page content'), out.markdown)
  assert.ok(
    out.methods.some((m) => m.startsWith('fetcher:nextjs-dev-errors@v') && m.includes('fellthrough-validation')),
    JSON.stringify(out.methods),
  )
})
