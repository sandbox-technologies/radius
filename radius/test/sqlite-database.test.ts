import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { openSqliteDatabase } from '../src/main/lib/persistence/sqlite-database.ts'

test('sqlite adapter normalizes unsupported bind values before native sqlite', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'radius-sqlite-adapter-'))
  try {
    const db = openSqliteDatabase({ dbPath: join(dir, 'test.sqlite') })
    db.exec('CREATE TABLE values_test (id INTEGER PRIMARY KEY, text_value TEXT, number_value INTEGER)')

    const insert = db.prepare('INSERT INTO values_test (id, text_value, number_value) VALUES (?, ?, ?)')
    const circular: Record<string, unknown> = { label: 'cycle' }
    circular.self = circular

    assert.doesNotThrow(() => insert.run(1, undefined, Number.NaN))
    assert.doesNotThrow(() => insert.run(2, Symbol('skip'), true))
    assert.doesNotThrow(() => insert.run(3, circular, 42n))

    const rows = db.prepare('SELECT id, text_value, number_value FROM values_test ORDER BY id').all() as Array<{
      id: number
      text_value: string | null
      number_value: number | string | null
    }>

    assert.equal(rows[0].id, 1)
    assert.equal(rows[0].text_value, null)
    assert.equal(rows[0].number_value, null)
    assert.equal(rows[1].id, 2)
    assert.equal(rows[1].text_value, null)
    assert.equal(rows[1].number_value, 1)
    assert.equal(rows[2].id, 3)
    assert.equal(rows[2].text_value, '{"label":"cycle","self":"[Circular]"}')
    assert.equal(String(rows[2].number_value), '42')
    const read = db.prepare('SELECT id FROM values_test WHERE number_value = ?')
    assert.ok(read.iterate)
    assert.deepEqual([...read.iterate(true)], read.all(1))
    const positional = db.prepare('SELECT id FROM values_test WHERE number_value = ?', { preferArrayRows: true })
    assert.deepEqual([...positional.iterate!(true)], [[2]])
    assert.equal((read.get(1) as { id: number }).id, 2, 'array mode is scoped to one prepared statement')
    const scan = db.prepare('SELECT id FROM values_test ORDER BY id')
    assert.ok(scan.iterate)
    for (const row of scan.iterate()) {
      assert.equal((row as { id: number }).id, 1)
      break
    }
    // An unclosed read on this connection would keep the table locked.
    db.exec('DROP TABLE values_test')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
