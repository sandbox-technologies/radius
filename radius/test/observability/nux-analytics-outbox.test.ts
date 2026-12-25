import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { createNuxAnalyticsOutbox } from '../../src/main/lib/nux-analytics-outbox'

function makeTempOutboxDir(t: test.TestContext): string {
  const directory = mkdtempSync(join(tmpdir(), 'radius-nux-outbox-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return join(directory, 'outbox')
}

function writeValidEventFile(dir: string, timestamp: number, sequence: number, id = randomUUID()): string {
  const file = `${timestamp}-1-${String(sequence).padStart(6, '0')}-${id}.json`
  const payload = {
    event: 'radius_nux_completed',
    properties: {
      nux_version: 2,
      nux_run_id: 'test-run',
      entrypoint: 'startup',
      step: 'auth',
      step_index: 2,
      event_id: id,
      occurred_at: new Date(timestamp).toISOString(),
    },
  }
  writeFileSync(join(dir, file), JSON.stringify(payload))
  return file
}

function withPatchedFs<K extends 'renameSync' | 'readFileSync'>(
  method: K,
  replacement: (original: (typeof import('node:fs'))[K]) => (typeof import('node:fs'))[K],
  run: () => void,
): void {
  const fs = createRequire(import.meta.url)('node:fs') as typeof import('node:fs')
  const original = fs[method]
  fs[method] = replacement(original)
  syncBuiltinESMExports()
  try {
    run()
  } finally {
    fs[method] = original
    syncBuiltinESMExports()
  }
}

test('retains a failed send across restart with its original identity and timestamp, without credentials', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'radius-nux-outbox-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const path = join(directory, 'outbox')
  let original: unknown
  const outbox = createNuxAnalyticsOutbox({
    path,
    retryMs: 60_000,
    report: reason => assert.fail(reason),
    send: async (item, accessToken) => {
      original = item
      assert.equal(await accessToken, 'test-access-token')
      return 'retry'
    },
  })

  outbox.enqueue('radius_nux_completed', {
    nux_version: 2, nux_run_id: 'test-run', entrypoint: 'startup', step: 'auth', step_index: 2,
  }, Promise.resolve('test-access-token'))
  await setImmediate()
  assert.ok(original)
  assert.doesNotMatch(readFileSync(join(path, readdirSync(path)[0]), 'utf8'), /test-access-token/)

  let replayed: unknown
  const restarted = createNuxAnalyticsOutbox({
    path,
    report: reason => assert.fail(reason),
    send: async (item, accessToken) => {
      assert.equal(accessToken, undefined)
      replayed = item
      return 'sent'
    },
  })
  restarted.start()
  await setImmediate()
  assert.deepEqual(replayed, original)
  assert.deepEqual(readdirSync(path), [])
})

test('load caps restored events at 512, keeps the oldest valid events, deletes overflow files, and reports overflow once', async t => {
  const path = makeTempOutboxDir(t)
  mkdirSync(path, { recursive: true })
  const baseTime = Date.now() - 10_000
  const files: string[] = []
  for (let i = 0; i < 600; i++) {
    files.push(writeValidEventFile(path, baseTime + i, i + 1))
  }
  files.sort()

  const reports: string[] = []
  const outbox = createNuxAnalyticsOutbox({
    path,
    retryMs: 60_000,
    report: reason => reports.push(reason),
    send: async () => 'retry',
  })
  outbox.start()
  await setImmediate()

  assert.deepEqual(reports, ['overflow'])
  assert.deepEqual(readdirSync(path).sort(), files.slice(0, 512))

  const sentFiles: string[] = []
  const drainOutbox = createNuxAnalyticsOutbox({
    path,
    report: reason => assert.fail(reason),
    send: async item => {
      sentFiles.push(item.properties.event_id)
      return 'sent'
    },
  })
  drainOutbox.start()
  await setImmediate()

  assert.equal(sentFiles.length, 512)
  assert.deepEqual(readdirSync(path), [])
})

test('load discards an earlier malformed file without dropping newer valid events inside the 512 cap', async t => {
  const path = makeTempOutboxDir(t)
  mkdirSync(path, { recursive: true })
  const baseTime = Date.now() - 10_000
  const malformed = `${baseTime - 1}-1-000001-${randomUUID()}.json`
  writeFileSync(join(path, malformed), '{"event":')
  const validFiles: string[] = []
  for (let i = 0; i < 512; i++) {
    validFiles.push(writeValidEventFile(path, baseTime + i, i + 1))
  }

  const reports: string[] = []
  const outbox = createNuxAnalyticsOutbox({
    path,
    retryMs: 60_000,
    report: reason => reports.push(reason),
    send: async () => 'retry',
  })
  outbox.start()
  await setImmediate()

  assert.deepEqual(reports, ['storage'])
  assert.deepEqual(readdirSync(path).sort(), validFiles.sort())
})

test('persist removes its temp file when renameSync fails', async t => {
  const path = makeTempOutboxDir(t)
  const reports: string[] = []
  let sawTempFile = false
  const outbox = createNuxAnalyticsOutbox({
    path,
    retryMs: 60_000,
    report: reason => reports.push(reason),
    send: async () => 'retry',
  })

  withPatchedFs('renameSync', () => ((from) => {
    sawTempFile = existsSync(from)
    throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
  }), () => {
    outbox.enqueue('radius_nux_completed', {
      nux_version: 2, nux_run_id: 'test-run', entrypoint: 'startup', step: 'auth', step_index: 2,
    })
  })
  await setImmediate()

  assert.equal(sawTempFile, true)
  assert.deepEqual(reports, ['storage'])
  assert.deepEqual(readdirSync(path), [])
})

test('load removes stale temp files while keeping recent ones', async t => {
  const path = makeTempOutboxDir(t)
  mkdirSync(path, { recursive: true })
  const stale = `${Date.now()}-1-000001-${randomUUID()}.json.tmp`
  const fresh = `${Date.now()}-1-000002-${randomUUID()}.json.tmp`
  writeFileSync(join(path, stale), '{"partial":')
  writeFileSync(join(path, fresh), '{"partial":')
  const twoMinutesAgo = new Date(Date.now() - 2 * 60 * 1000)
  utimesSync(join(path, stale), twoMinutesAgo, twoMinutesAgo)

  const reports: string[] = []
  const outbox = createNuxAnalyticsOutbox({
    path,
    report: reason => reports.push(reason),
    send: async () => 'sent',
  })
  outbox.start()
  await setImmediate()

  assert.deepEqual(reports, [])
  assert.deepEqual(readdirSync(path), [fresh])
})

test('load deletes malformed JSON and null records but retains files that hit transient read errors', async t => {
  const path = makeTempOutboxDir(t)
  mkdirSync(path, { recursive: true })
  const truncated = `0000000000000-1-000001-${randomUUID()}.json`
  const nullRecord = `0000000000000-1-000002-${randomUUID()}.json`
  const transient = writeValidEventFile(path, Date.now() - 1_000, 3)
  writeFileSync(join(path, truncated), '{"event":')
  writeFileSync(join(path, nullRecord), 'null')

  const reports: string[] = []
  const outbox = createNuxAnalyticsOutbox({
    path,
    report: reason => reports.push(reason),
    send: async () => 'sent',
  })
  withPatchedFs('readFileSync', original => ((filePath, ...rest) => {
    if (String(filePath).endsWith(transient)) {
      throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
    }
    return (original as (...args: unknown[]) => unknown)(filePath, ...rest) as ReturnType<typeof original>
  }) as typeof original, () => {
    outbox.start()
  })
  await setImmediate()

  assert.deepEqual(reports, ['storage', 'storage', 'storage'])
  assert.deepEqual(readdirSync(path), [transient])
})
