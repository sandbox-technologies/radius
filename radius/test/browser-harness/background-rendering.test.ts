import test from 'node:test'
import assert from 'node:assert/strict'
import { acquireBackgroundRendering } from '../../src/main/features/browser-harness/session/background-rendering.ts'
import { AgentPage } from '../../src/main/features/browser-harness/session/agent-page.ts'
import { FakeCdp, FakeWebContents } from './helpers/session-fakes.ts'

test('native rendering claims preserve scheduler throttling through acquire and release', () => {
  const wc = new FakeWebContents(805)
  let released = false
  Object.assign(wc, {
    getBackgroundThrottling: () => true,
    setBackgroundThrottling: () => { throw new Error('Native capture must preserve lifecycle visibility') },
    _acquireBackgroundRendering: () => 1,
    _releaseBackgroundRendering: () => { released = true; return true },
  })
  acquireBackgroundRendering(wc.asWebContents())()
  assert.equal(released, true)
})

test('overlapping controllers release only their own rendering lease and restore original throttling', () => {
  const wc = new FakeWebContents(801)
  wc.setBackgroundThrottling(false)
  let acquires = 0
  const releases: number[] = []
  Object.assign(wc, {
    getBackgroundThrottling: () => false,
    _acquireBackgroundRendering: () => ++acquires,
    _releaseBackgroundRendering: (id: number) => { releases.push(id); return true },
  })
  const first = acquireBackgroundRendering(wc.asWebContents())
  const second = acquireBackgroundRendering(wc.asWebContents())
  assert.equal(acquires, 1)
  first(); first()
  assert.deepEqual(releases, [])
  second()
  assert.deepEqual(releases, [1])
  assert.equal(wc.backgroundThrottling, false)
})

test('release queued during claim waits for emulation and restores policy', async () => {
  const wc = new FakeWebContents(802)
  const cdp = new FakeCdp()
  let finish!: () => void
  cdp.sendJson = async () => { await new Promise<void>((resolve) => { finish = resolve }) }
  const page = new AgentPage({ wc: wc.asWebContents(), cdp, kind: 'borrowed', presentation: 'projected' })
  const applied = page.applyBackgroundInputEmulation()
  await new Promise((resolve) => setImmediate(resolve))
  const released = page.releaseBackgroundControl()
  finish()
  await applied
  await new Promise((resolve) => setImmediate(resolve))
  finish()
  await released
  assert.equal(wc.backgroundThrottling, true)
  assert.equal(page.hasBackgroundInputEmulation(), false)
})

test('destroyed targets release bookkeeping without calling a dead native object', () => {
  const wc = new FakeWebContents(803)
  const release = acquireBackgroundRendering(wc.asWebContents())
  wc.destroy()
  wc.setBackgroundThrottling = () => { throw new Error('dead native object') }
  assert.doesNotThrow(release)
})

test('overlapping page wrappers share emulation ownership and serialize the final cleanup', async () => {
  const wc = new FakeWebContents(804)
  const cdp = new FakeCdp()
  const first = new AgentPage({ wc: wc.asWebContents(), cdp, kind: 'owned', presentation: 'projected' })
  const second = new AgentPage({ wc: wc.asWebContents(), cdp, kind: 'borrowed', presentation: 'projected' })
  await first.applyBackgroundEmulation()
  await second.applyBackgroundInputEmulation()
  await first.releaseBackgroundControl()
  assert.equal(wc.backgroundThrottling, false)
  assert.equal(second.hasBackgroundEmulation(), true)
  assert.equal(cdp.sent.some(call => call.method === 'Emulation.clearDeviceMetricsOverride'), false)
  await second.releaseBackgroundControl()
  assert.equal(wc.backgroundThrottling, true)
  assert.equal(cdp.sent.filter(call => call.method === 'Emulation.clearDeviceMetricsOverride').length, 1)
  assert.equal(first.hasBackgroundEmulation(), false)
})
