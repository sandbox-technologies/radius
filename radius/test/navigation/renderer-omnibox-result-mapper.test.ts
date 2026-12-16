import assert from 'node:assert/strict'
import test from 'node:test'

import { DEFAULT_SEARCH_PROVIDER } from '../../src/shared/navigation/intent.ts'
import {
  RendererOmniboxResultMapper,
  MAX_NATIVE_OMNIBOX_SUGGESTION_ROWS,
  normalizeSearchSuggestionKey,
} from '../../src/renderer/features/navigation/services/renderer-omnibox-result-mapper.ts'
import type { OmniboxCapableWebContents } from '../../src/renderer/features/navigation/services/renderer-omnibox-chromium-session-service.ts'

const mapper = new RendererOmniboxResultMapper({
  getCachedFavicon: (value) => value === 'https://cached.test/' ? 'data:cached' : undefined,
  ensureFavicon: async (value) => value ? `data:image:${value}` : null,
  ensureSavedPageFavicon: async (value) => value === 'https://saved.test/' ? 'data:saved' : null,
})

test('search suggestion keys normalize case and repeated whitespace', () => {
  assert.equal(normalizeSearchSuggestionKey('  Radius   Browser  '), 'radius browser')
  assert.equal(normalizeSearchSuggestionKey(undefined), '')
})

test('mapper filters entity rows and preserves tail suggestions within the eight-row budget', async () => {
  const suggestions = Array.from({ length: 12 }, (_, index) => ({
    matchId: `row-${index}`,
    type: index === 1 ? 'entity' : index >= 8 ? 'search-suggest-tail' : 'search-suggest',
    contents: `result ${index}`,
    contentsPrefix: index >= 8 ? 'long query ' : '',
    description: '',
    destinationUrl: '',
    fillIntoEdit: `long query result ${index}`,
    ...(index === 1 ? { entityId: 'entity-1' } : {}),
  }))
  const result = await mapper.map({
    result: { requestId: 'request', suggestions },
    input: 'long query',
    promptId: 'prompt',
    searchProvider: DEFAULT_SEARCH_PROVIDER,
    webContents: null,
    lastSearchDescription: 'Google Search',
  })

  assert.equal(result.suggestions.length, MAX_NATIVE_OMNIBOX_SUGGESTION_ROWS)
  assert.equal(result.suggestions.some((item) => item.id === 'row-1'), false)
  assert.equal(result.suggestions.some((item) => item.type === 'search-suggest-tail'), true)
})

test('header search preserves Chromium descriptions and leaves undescribed suggestions plain', async () => {
  const result = await mapper.map({
    result: { requestId: 'header', suggestions: ['', 'Search Google'].map((description, index) => ({
      matchId: String(index), type: 'search-suggest', contents: `query ${index}`, description,
      destinationUrl: '', fillIntoEdit: `query ${index}`,
    })) },
    input: 'query', promptId: 'header', searchProvider: DEFAULT_SEARCH_PROVIDER,
    webContents: null, lastSearchDescription: 'Google Search', useNativeSearchDescriptions: true,
  })
  assert.deepEqual(result.suggestions.map(row => row.subtitle), ['', 'Search Google'])
})

test('mapper preserves Chromium identity in streaming mode', async () => {
  const result = await mapper.map({
    result: {
      requestId: 'request-native',
      suggestions: [{
        matchId: 'native-row',
        type: 'search-suggest',
        contents: 'radius browser',
        description: '',
        destinationUrl: 'https://chromium-owned.test/search',
        fillIntoEdit: 'radius browser',
      }],
    },
    input: 'radius browser',
    promptId: 'prompt',
    preserveNativeAuthority: true,
    searchProvider: DEFAULT_SEARCH_PROVIDER,
    webContents: null,
    lastSearchDescription: 'Google Search',
  })

  assert.equal(result.suggestions[0]?.requestId, 'request-native')
  assert.equal(result.suggestions[0]?.url, 'https://chromium-owned.test/search')
})

test('mapper never synthesizes a fallback row for an empty Chromium streaming result', async () => {
  const result = await mapper.map({
    result: {
      requestId: 'request-empty-native',
      suggestions: [],
    },
    input: 'radius browser',
    promptId: 'prompt',
    preserveNativeAuthority: true,
    searchProvider: DEFAULT_SEARCH_PROVIDER,
    webContents: null,
    lastSearchDescription: 'Google Search',
  })

  assert.deepEqual(result.suggestions, [])
})

test('mapper keeps the typed-search fallback for an empty non-streaming result', async () => {
  const result = await mapper.map({
    result: {
      requestId: 'request-empty-legacy',
      suggestions: [],
    },
    input: 'radius browser',
    promptId: 'prompt',
    searchProvider: DEFAULT_SEARCH_PROVIDER,
    webContents: null,
    lastSearchDescription: 'Google Search',
  })

  assert.equal(result.suggestions.length, 1)
  assert.equal(result.suggestions[0]?.id, 'prompt:typed-search')
  assert.equal(result.suggestions[0]?.title, 'radius browser')
})

test('mapper converts search-history pages and resolves saved favicons', async () => {
  const result = await mapper.map({
    result: {
      requestId: 'request-history',
      suggestions: [{
        matchId: 'history-row',
        type: 'history-url',
        contents: 'https://www.google.com/search?q=radius',
        description: 'Google result',
        destinationUrl: 'https://www.google.com/search?q=radius',
        fillIntoEdit: 'https://www.google.com/search?q=radius',
      }, {
        matchId: 'saved-row',
        type: 'history-url',
        contents: 'Saved',
        description: 'Saved page',
        destinationUrl: 'https://saved.test/',
        fillIntoEdit: 'https://saved.test/',
      }],
    },
    input: 'radius',
    promptId: 'prompt',
    searchProvider: DEFAULT_SEARCH_PROVIDER,
    webContents: { id: 1 } as OmniboxCapableWebContents,
    lastSearchDescription: 'Google Search',
  })

  assert.equal(result.suggestions[0]?.type, 'search-history')
  assert.equal(result.suggestions[0]?.title, 'radius')
  assert.equal(result.suggestions[1]?.faviconDataUri, 'data:saved')
})
