import assert from 'node:assert/strict'
import test from 'node:test'

import { loadSourceDeclarations } from '../helpers/source-declarations'
import { t } from '../../src/shared/i18n'

const { buildNavigationHistoryMenuItems } = loadSourceDeclarations(
  'src/main/features/navigation/navigation-history-menu.ts',
  ['MAX_MENU_LABEL_LENGTH', 'MAX_MENU_ENTRIES', 'normalizeMenuEntry', 'menuLabelForEntry', 'buildNavigationHistoryMenuItems'],
  { t },
)

function menuLabel(entry: { title: string; url: string }): string {
  const items = buildNavigationHistoryMenuItems(
    { direction: 'forward', entries: [{ index: 0, ...entry }], screenX: 0, screenY: 0 },
    () => {},
  )
  assert.equal(items.length, 1)
  return items[0].label
}

function hasLoneSurrogate(value: string): boolean {
  return /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(value)
}

test('Back/Forward menu truncates long titles without splitting an emoji', () => {
  const label = menuLabel({ title: `${'a'.repeat(86)}🎉 release notes and more`, url: 'https://example.com' })
  assert.equal(label, `${'a'.repeat(86)}🎉...`)
  assert.equal(hasLoneSurrogate(label), false)
})

test('Back/Forward menu keeps a joined emoji whole at the cut', () => {
  const label = menuLabel({ title: `${'p'.repeat(86)}👩‍💻 workspace overview page`, url: 'https://example.com' })
  assert.equal(label, `${'p'.repeat(86)}👩‍💻...`)
})

test('Back/Forward menu puts a multi-line title on one line', () => {
  assert.equal(
    menuLabel({ title: 'Release notes\n\n\tVersion 2', url: 'https://example.com' }),
    'Release notes Version 2',
  )
})

test('Back/Forward menu keeps short titles unchanged', () => {
  assert.equal(menuLabel({ title: 'Plan the release 🚀', url: 'https://example.com' }), 'Plan the release 🚀')
})

test('Back/Forward menu falls back to the URL for an empty title', () => {
  assert.equal(menuLabel({ title: '   ', url: 'https://example.com/page' }), 'https://example.com/page')
})
