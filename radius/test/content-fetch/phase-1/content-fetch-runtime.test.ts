import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { createContentFetchRuntime } from '../../../src/main/lib/content-fetch/content-fetch-runtime-core.ts'
import { setContentFetchAdmission } from '../../../src/main/lib/content-fetch/content-fetch-admission.ts'
import { fetchTabAttachment, registerExtractor } from '../../../src/main/lib/content-fetch/content-fetch-controller.ts'
import { extractFromPDFBytes } from '../../../src/main/lib/content-fetch/pdf/pdf-content-fetch-controller.ts'
import { getPDFTextBackend, setPDFTextBackend } from '../../../src/main/lib/content-fetch/pdf/pdf-utilities.ts'
import { registerIntegration, runIntegration } from '../../../src/main/lib/content-fetch/integrations/integration-controller.ts'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

test('unused content extraction never imports implementations at startup or quit', async () => {
  let loads = 0
  const runtime = createContentFetchRuntime(async () => { loads++; return { install() {}, async dispose() {} } })
  assert.equal(loads, 0)
  await runtime.close()
  await assert.rejects(runtime.run(async () => 1), /closed/)
  assert.equal(loads, 0)
})

test('concurrent first uses share one installation, then quit waits for admitted extraction before cleanup', async () => {
  const loading = deferred<void>(), reading = deferred<number>(), events: string[] = []
  const runtime = createContentFetchRuntime(async () => {
    events.push('load'); await loading.promise
    return { install() { events.push('install') }, async dispose() { events.push('dispose') } }
  })
  const first = runtime.run(async () => { events.push('read'); return reading.promise })
  const second = runtime.run(async () => 'second')
  await Promise.resolve()
  assert.deepEqual(events, ['load'])
  loading.resolve()
  assert.equal(await second, 'second')
  const closing = runtime.close()
  assert.equal(runtime.close(), closing)
  await assert.rejects(runtime.run(async () => 'late'), /closed/)
  assert.deepEqual(events, ['load', 'install', 'read'])
  reading.resolve(42)
  assert.equal(await first, 42)
  await closing
  assert.deepEqual(events, ['load', 'install', 'read', 'dispose'])
})

test('shutdown during import prevents installation and dispatch without starting another runtime', async () => {
  const loaded = deferred<void>()
  const runtime = createContentFetchRuntime(async () => {
    await loaded.promise
    return { install() { assert.fail('must not install after shutdown') }, async dispose() {} }
  })
  const pending = runtime.run(async () => assert.fail('must not dispatch after shutdown'))
  await Promise.resolve()
  const closing = runtime.close()
  loaded.resolve()
  await assert.rejects(pending, /closed/)
  await closing
})

test('initialization errors remain explicit and do not retry partially registered integrations', async () => {
  let loads = 0
  const runtime = createContentFetchRuntime(async () => { loads++; throw Error('integration failed') })
  await assert.rejects(runtime.run(async () => 1), /integration failed/)
  await assert.rejects(runtime.run(async () => 2), /integration failed/)
  assert.equal(loads, 1)
  await runtime.close()
})

test('partial installation failures still release the loaded implementation during shutdown', async () => {
  let disposed = 0
  const runtime = createContentFetchRuntime(async () => ({
    install() { throw Error('partial install') }, async dispose() { disposed++ },
  }))
  await assert.rejects(runtime.run(async () => 1), /partial install/)
  await runtime.close()
  assert.equal(disposed, 1)
})

test('tab, PDF and named integration entrypoints wait for demand initialization and execute real controllers', async () => {
  const loading = deferred<void>(), prior = getPDFTextBackend()
  let loads = 0
  const runtime = createContentFetchRuntime(async () => {
    loads++; await loading.promise
    return {
      install() {
        registerExtractor({ name: 'github', match: url => url === 'https://demand.test' ? 999 : undefined,
          async run() { return { markdown: 'Demand-loaded tab content', methods: ['github'] } } })
        setPDFTextBackend({ available: true, async extractText() { return { pages: [
          { pageNumber: 1, text: 'Demand-loaded PDF content is ready for this page.', empty: false },
        ] } } })
        registerIntegration({ name: 'demand-test', version: 1, match: () => undefined, async run() { return 'integration-ready' } })
      },
      async dispose() { setPDFTextBackend(prior) },
    }
  })
  const release = setContentFetchAdmission(runtime.run)
  try {
    const tab = fetchTabAttachment({ kind: 'browser-tab', tabId: 'tab:90', tabIds: ['tab:90'], url: 'https://demand.test' },
      { source: 'user-attached-tab', callSource: 'chat' })
    const pdf = extractFromPDFBytes(new Uint8Array(), { enableOCR: false })
    const integration = runIntegration('demand-test', { url: 'https://demand.test', fetchWithSession: fetch,
      evaluateInPage: async () => { throw Error('not used') } })
    await Promise.resolve()
    assert.equal(loads, 1)
    loading.resolve()
    assert.equal((await tab).resolved.contentMarkdown, 'Demand-loaded tab content')
    assert.match((await pdf).fullText, /Demand-loaded PDF/)
    assert.equal(await integration, 'integration-ready')
  } finally { await runtime.close(); release() }
})

test('browser startup registers admission, not content catalogs, PDF engines or the unused persistent cache', () => {
  const main = readFileSync(resolve(import.meta.dirname, '../../../src/main/index.ts'), 'utf8')
  assert.match(main, /installContentFetchRuntime\(\)/)
  assert.doesNotMatch(main, /import ['"]@main\/lib\/content-fetch\/(?:extractors|integrations|fetchers|pdf)\//)
  assert.doesNotMatch(main, /installContentFetchCachePersistence|installPDFJSBackend|installTesseractOCRBackend/)
})
