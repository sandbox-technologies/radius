import assert from 'node:assert/strict'
import test from 'node:test'
import { settingsImportRow } from '../../src/shared/settings/import-presentation'

test('Import Profile enters the standalone wizard instead of the per-data import picker', () => {
  const row = settingsImportRow('browser', 'Bring in profiles')
  assert.deepEqual(row.actionPayload, { type: 'import-chrome-profile' })
  assert.equal(row.buttonLabel, 'Bring In…')
  assert.equal(row.menuOptions, undefined)
})

test('targeted data imports keep their existing source picker and scope', () => {
  for (const kind of ['tabs', 'passwords', 'bookmarks', 'history', 'extensions', 'autofill'] as const) {
    const row = settingsImportRow(kind, 'Import')
    assert.equal(row.actionPayload, undefined)
    assert.ok(row.menuOptions!.length > 1)
    for (const option of row.menuOptions!.slice(1)) {
      assert.equal((option.actionPayload as { kind: string }).kind, kind)
    }
  }
})
