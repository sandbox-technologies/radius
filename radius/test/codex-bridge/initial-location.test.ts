import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import test from 'node:test'
import { getCodexBridgeThreadStore, setInitialCodexLocation } from '../../src/main/lib/codex/thread-map'

test('cold Codex location selection shares durable runner bookkeeping without changing existing threads', async () => {
  const home = await mkdtemp(join(tmpdir(), 'radius-codex-initial-location-'))
  const previous = process.env.RADIUS_HOME
  process.env.RADIUS_HOME = home
  try {
    const store = getCodexBridgeThreadStore()
    const location = { host: 'test-mac', cwd: '/project', rolloutPath: '', homeRolloutPath: null }
    assert.equal(setInitialCodexLocation('fresh', location.host, location.cwd), true)
    assert.deepEqual(store.getLocation('fresh'), location)
    assert.equal(setInitialCodexLocation('fresh', null), true)
    assert.equal(store.getLocation('fresh'), null)
    assert.equal(setInitialCodexLocation('fresh', location.host, location.cwd), true)
    store.setCodexThreadId('fresh', 'already-created')
    assert.equal(setInitialCodexLocation('fresh', 'another-mac', '/other'), false)
    assert.equal(setInitialCodexLocation('fresh', null), false)
    assert.deepEqual(store.getLocation('fresh'), location)
    assert.equal(store.getCodexThreadId('fresh'), 'already-created')
    store.setCodexThreadId('local', 'already-local')
    assert.equal(setInitialCodexLocation('local', location.host, location.cwd), false)
    assert.equal(store.getLocation('local'), null)
    assert.equal(store.getLocation('unrelated'), null)
  } finally {
    if (previous === undefined) delete process.env.RADIUS_HOME
    else process.env.RADIUS_HOME = previous
    await rm(home, { recursive: true, force: true })
  }
})
