import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import test from 'node:test'
import ts from 'typescript'
import type { ImportBatch } from '../../src/main/features/settings/import-data/models'
import type { BrowserShellProfileRecord } from '../../src/shared/profiles/contracts'
import { importFirefoxProfileToProfile } from '../../src/main/features/profiles/import/firefox-profile-import'
import type { FirefoxSqliteReader } from '../../../packages/profile-extractor/src/firefox-reader'

const require = createRequire(import.meta.url)
function loadWriter(alreadyPresent: number) {
  const path = resolve(import.meta.dirname, '../../src/main/features/settings/import-data/writer.ts')
  const output = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const module = { exports: {} as typeof import('../../src/main/features/settings/import-data/writer') }
  const dependencies: Record<string, unknown> = {
    electron: { app: { on() {}, removeListener() {} } },
    './bookmark-merge': {
      planBookmarkMerge: (nodes: unknown[]) => ({ batches: [{ nodes }], alreadyPresent }),
    },
  }
  runInNewContext(output, { module, exports: module.exports, Buffer, setImmediate, setTimeout, clearTimeout, performance, URL,
    require(id: string) {
      if (Object.hasOwn(dependencies, id)) return dependencies[id]
      if (id.startsWith('node:')) return require(id)
      return {}
    },
  }, { filename: path })
  return module.exports
}

const batch: ImportBatch = { kind: 'bookmarks', entries: [
  { title: 'Research', children: [{ title: 'Example', url: 'https://example.invalid' }] },
] }

async function bookmarkNotes(alreadyPresent: number, emptyFolders: number) {
  const { ChromiumDestinationWriter } = loadWriter(alreadyPresent)
  const writer = new ChromiumDestinationWriter({
    async importBookmarks() {
      return { success: true, counts: { bookmarkUrls: 1 }, warnings: [],
        skipped: emptyFolders ? [{ reason: 'empty-node', count: emptyFolders }] : [] }
    },
  } as unknown as Electron.Session)
  // Copied out of the VM context so deepEqual compares plain arrays.
  return [...(await writer.write(batch)).notes ?? []]
}

test('bookmark import notes use the singular for one', async () => {
  assert.deepEqual(await bookmarkNotes(1, 1), [
    '1 bookmark was already here and was left as it is.',
    '1 empty bookmark folder was skipped.',
  ])
})

test('bookmark import notes keep the plural for more than one', async () => {
  assert.deepEqual(await bookmarkNotes(3, 2), [
    '3 bookmarks were already here and were left as they are.',
    '2 empty bookmark folders were skipped.',
  ])
})

async function signInNotes(alreadyHere: number) {
  const { ChromiumDestinationWriter } = loadWriter(0)
  const existing = Array.from({ length: alreadyHere }, (_, index) => ({ name: `kept-${index}`, domain: 'example.invalid', hostOnly: true, path: '/' }))
  const writer = new ChromiumDestinationWriter({ cookies: {
    async get() { return existing },
    async set() {},
    async flushStore() {},
  } } as unknown as Electron.Session)
  const entries = [...existing.map(({ name }) => name), 'new'].map(name => ({ url: 'https://example.invalid/', name, value: 'source', path: '/' }))
  return [...(await writer.write({ kind: 'cookies', entries } as ImportBatch)).notes ?? []]
}

test('sign-in import note uses the singular for one', async () => {
  assert.deepEqual(await signInNotes(1), ['1 sign-in was already here and was left as it is.'])
  assert.deepEqual(await signInNotes(2), ['2 sign-ins were already here and were left as they are.'])
})

const columns = ['id', 'type', 'parent', 'position', 'title', 'dateAdded', 'guid', 'fk', 'url', 'visit_count', 'last_visit_date', 'place_id', 'visit_date', 'visit_type', 'from_visit']
function firefoxDatabase(visitCount: number): FirefoxSqliteReader {
  return (_path, read) => read(sql => {
    if (sql.startsWith('PRAGMA')) return columns.map(name => ({ name }))
    if (sql.includes('FROM moz_bookmarks')) return [{ id: 1, type: 2, parent: 0, position: 0, title: '', guid: 'root________' }]
    if (sql.includes('SELECT * FROM moz_places')) return [{ id: 1, url: 'https://same.invalid', title: 'Same', visit_count: visitCount, last_visit_date: visitCount * 1000000 }]
    if (sql.includes('SELECT * FROM moz_historyvisits')) return Array.from({ length: visitCount }, (_, index) => ({ id: index + 1, place_id: 1, visit_date: (index + 1) * 1000000, visit_type: 1, from_visit: index }))
    throw new Error(`Unexpected synthetic query: ${sql}`)
  })
}

async function firefoxHistoryWarnings(visitCount: number, acknowledged: number) {
  const out = await importFirefoxProfileToProfile({
    sourceProfilePath: '/synthetic',
    profile: { partition: 'persist:synthetic-firefox-target' } as BrowserShellProfileRecord,
    stores: { history: true },
  }, {
    sqliteReader: firefoxDatabase(visitCount),
    getSession: () => ({
      async importBookmarks() { return { success: true, counts: { bookmarkUrls: 0 } } },
      async importHistory() { return { success: true, counts: { history: acknowledged } } },
      async flushProfileStores() {},
    }),
  })
  return out.warnings.filter(warning => warning.includes('acknowledged as imported'))
}

test('Firefox unacknowledged-records warning uses the singular for one', async () => {
  assert.deepEqual(await firefoxHistoryWarnings(2, 1), ['Firefox history: 1 submitted record was not acknowledged as imported.'])
  assert.deepEqual(await firefoxHistoryWarnings(3, 1), ['Firefox history: 2 submitted records were not acknowledged as imported.'])
})
