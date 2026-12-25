import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'

import { loadSourceDeclarations } from '../helpers/source-declarations'

const SNAPSHOT_BUILDER = 'src/main/features/settings/settings-snapshot-builder.ts'

// Runs the real row builder from the native Settings snapshot.
const { buildBookmarkBarVisibilityRow } = loadSourceDeclarations(SNAPSHOT_BUILDER, [
  'infoRow', 'BOOKMARK_BAR_VISIBILITY_OPTIONS', 'buildBookmarkBarVisibilityRow',
])

type MenuOption = {
  id: string
  label: string
  selected?: boolean
  actionPayload: { type: string; key: string; value: string }
}
type Row = { id: string; label: string; value?: string; menuOptions?: MenuOption[] }

const build = (visibility: unknown) => buildBookmarkBarVisibilityRow(visibility) as Row

test('bookmarks bar row offers all three modes, each saving bookmarkBarVisibility', () => {
  const row = build('newtab')
  assert.equal(row.id, 'bookmark-bar-visibility')
  assert.equal(row.label, 'Show bookmarks bar')
  assert.deepEqual(
    row.menuOptions?.map((option) => [option.id, option.label]),
    [['always', 'Always'], ['newtab', 'On New Tab Only'], ['never', 'Never']],
  )
  for (const option of row.menuOptions ?? []) {
    assert.deepEqual(option.actionPayload, {
      type: 'update-preference',
      key: 'bookmarkBarVisibility',
      value: option.id,
    })
  }
})

test('bookmarks bar row marks the current mode, including Never', () => {
  for (const [visibility, label] of [['always', 'Always'], ['newtab', 'On New Tab Only'], ['never', 'Never']]) {
    const row = build(visibility)
    assert.equal(row.value, label)
    assert.deepEqual(
      row.menuOptions?.filter((option) => option.selected).map((option) => option.id),
      [visibility],
    )
  }
})

test('bookmarks bar row falls back to On New Tab Only for an unknown value', () => {
  const row = build('sometimes')
  assert.equal(row.value, 'On New Tab Only')
  assert.deepEqual(row.menuOptions?.filter((option) => option.selected).map((option) => option.id), ['newtab'])
})

test('the Tabs pane (shown under Appearance) includes the bookmarks bar row', async () => {
  const source = await readFile(join(import.meta.dirname, '../..', SNAPSHOT_BUILDER), 'utf8')
  assert.match(
    source,
    /case 'tabs':\s*panes\.tabs = \{[\s\S]*?buildBookmarkBarVisibilityRow\(preferences\.bookmarkBarVisibility\)[\s\S]*?\n {8}break/,
  )
})
