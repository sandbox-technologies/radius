import test from 'node:test'
import assert from 'node:assert/strict'

import { linkedInFetcher } from '../../../src/main/lib/content-fetch/fetchers/linkedin.ts'
import { recordContentFetch } from '../../../src/main/lib/content-fetch/fetchers/telemetry.ts'
import { setExecInTabForTesting } from '../../../src/main/lib/content-fetch/fetchers/webcontents-exec.ts'

function makeContext() {
  return {
    descriptor: {
      kind: 'browser-tab' as const,
      tabId: '42',
      tabIds: ['42'],
      url: 'https://www.linkedin.com/in/example/',
      title: 'LinkedIn',
    },
    url: new URL('https://www.linkedin.com/in/example/'),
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

test('linkedInFetcher returns markdown for a profile experience section', async () => {
  stubExecInTab({
    ok: true,
    name: 'Ada Lovelace',
    experience: 'Analytical Engine Researcher\nLondon',
  })

  const result = await linkedInFetcher.fetch(makeContext())

  assert.equal(result.ok, true)
  assert.equal(result.ok && result.method, 'dom-linkedin')
  assert.equal(
    result.ok ? result.content.markdown : '',
    '# Ada Lovelace\n\n## Experience\n\nAnalytical Engine Researcher\nLondon',
  )
})

test('linkedInFetcher.match accepts apex and subdomains of linkedin.com', () => {
  const descriptor = { kind: 'browser-tab' as const, tabId: '42', tabIds: ['42'], url: '', title: '' }
  assert.equal(linkedInFetcher.match(new URL('https://linkedin.com/in/example'), descriptor), true)
  assert.equal(linkedInFetcher.match(new URL('https://www.linkedin.com/in/example'), descriptor), true)
  assert.equal(linkedInFetcher.match(new URL('https://uk.linkedin.com/in/example'), descriptor), true)
})

test('linkedInFetcher.match rejects look-alike attacker domains', () => {
  const descriptor = { kind: 'browser-tab' as const, tabId: '42', tabIds: ['42'], url: '', title: '' }
  assert.equal(linkedInFetcher.match(new URL('https://evillinkedin.com/in/example'), descriptor), false)
  assert.equal(linkedInFetcher.match(new URL('https://linkedin.com.attacker.com/in/example'), descriptor), false)
  assert.equal(linkedInFetcher.match(new URL('https://notlinkedin.com/in/example'), descriptor), false)
})

