import assert from 'node:assert/strict'
import test from 'node:test'
import { WindowOmniboxFavicons } from '../../src/main/browser-runtime/window-omnibox-favicons'
import type { OmniboxContentSource } from '../../src/shared/navigation/omnibox/chromium-session-service'

const bytes = new Uint8Array([137, 80, 78, 71])
const data = `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`
const suggest = async (): Promise<never> => { throw Error('Favicon lookup must not start a query') }

test('closed history pages resolve from Chromium and coalesce/cache local artwork', async () => {
  let calls = 0
  const host = new WindowOmniboxFavicons(() => ({ key: 'default', authorized: () => true }), () => undefined)
  const source: OmniboxContentSource = { id: 1, omnibox: { suggest, getFaviconForPageUrl: async (url, size) => {
    calls++; assert.equal(url, 'https://history.test/'); assert.equal(size, 32)
    return { pngData: bytes, faviconUrl: 'https://history.test/icon.png' }
  } } }
  assert.deepEqual(await Promise.all([1, 2].map(() => host.ensureSavedPageFavicon('https://history.test/', source))), [data, data])
  assert.equal(calls, 1)
  assert.equal(host.getCachedFavicon('https://history.test/'), data)
  assert.equal(await host.ensureFavicon('https://history.test/icon.png'), data)
  assert.equal(await host.ensureFavicon('https://unvisited.test/icon.png'), null, 'never fetch arbitrary remote images')
})

test('profile changes and authorization revocation fence late history icons', async () => {
  let key = 'one', generation = 0, resolve!: (value: { pngData: Uint8Array }) => void
  const host = new WindowOmniboxFavicons(() => { const captured = generation; return { key, authorized: () => generation === captured } }, () => undefined)
  const source = { id: 1, omnibox: { suggest, getFaviconForPageUrl: () => new Promise<{ pngData: Uint8Array }>(done => { resolve = done }) } }
  for (const change of [() => { key = 'two' }, () => { generation++ }]) {
    const pending = host.ensureSavedPageFavicon('https://history.test/', source)
    await Promise.resolve(); change(); resolve({ pngData: bytes })
    assert.equal(await pending, null)
    assert.equal(host.getCachedFavicon('https://history.test/'), undefined)
  }
})

test('missing icons are retryable, destroyed sources and non-web URLs do not query', async () => {
  let calls = 0
  const host = new WindowOmniboxFavicons(() => ({ key: 'one', authorized: () => true }), () => 'https://icon.test/')
  const source = { id: 1, isDestroyed: false, omnibox: { suggest, getFaviconForPageUrl: async () => {
    calls++; return calls === 1 ? null : { pngData: bytes }
  } } }
  assert.equal(host.getCachedFavicon('https://history.test/'), undefined, 'native rows need data, not HTTP URLs')
  assert.equal(await host.ensureSavedPageFavicon('radius://chat/', source), null)
  assert.equal(await host.ensureSavedPageFavicon('https://history.test/', source), null)
  assert.equal(await host.ensureSavedPageFavicon('https://history.test/', source), data)
  source.isDestroyed = true
  assert.equal(await host.ensureSavedPageFavicon('https://other.test/', source), null)
  assert.equal(calls, 2)
})

test('history artwork cache remains bounded across many queries and profiles', async () => {
  let key = 'one', calls = 0
  const host = new WindowOmniboxFavicons(() => ({ key, authorized: () => true }), () => undefined)
  const source = { id: 1, omnibox: { suggest, getFaviconForPageUrl: async () => { calls++; return { pngData: bytes } } } }
  for (let i = 0; i < 513; i++) await host.ensureSavedPageFavicon(`https://history.test/${i}`, source)
  assert.equal(host.getCachedFavicon('https://history.test/0'), undefined)
  assert.equal(host.getCachedFavicon('https://history.test/512'), data)
  key = 'two'
  assert.equal(host.getCachedFavicon('https://history.test/512'), undefined)
  await host.ensureSavedPageFavicon('https://history.test/512', source)
  assert.equal(calls, 514)
})
