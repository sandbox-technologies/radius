import assert from 'node:assert/strict'
import test from 'node:test'
import { closeRestoreEvidence } from '../../scripts/lib/close-restore-evidence.mjs'

const events = (transport: string, restoreTokenRequested = true) => [{
  name: 'tabManager.closeActiveTab.nativeFastRequest',
  detail: { transport, closedTabIds: [42], restoreTokenRequested },
}]
test('main close requires an exact matching owner and restore token notification', () => {
  const input = { tabId: 42, recordedToken: 'token', restoredMode: 'live', events: events('browser-window-ipc'),
    mainCommit: { request: { tabId: 42, restoreToken: 'token' } } }
  assert.equal(closeRestoreEvidence(input).consistent, true)
  assert.equal(closeRestoreEvidence({ ...input, mainCommit: null, events: [] }).consistent, false)
  assert.equal(closeRestoreEvidence({ ...input, recordedToken: 'other-token' }).consistent, false)
  assert.equal(closeRestoreEvidence({ ...input, tabId: 99 }).consistent, false)
})
for (const transport of ['renderer-mojo', 'browser-window-ipc']) test(`${transport} command requires its accepted receipt and native live restoration`, () => {
  const input = { tabId: 42, recordedToken: 'token', mainCommit: null,
    restoredMode: 'live', events: events(transport) }
  assert.equal(closeRestoreEvidence(input).consistent, true)
  assert.equal(closeRestoreEvidence({ ...input, events: [] }).consistent, false)
  assert.equal(closeRestoreEvidence({ ...input, events: events(transport, false) }).consistent, false)
  assert.equal(closeRestoreEvidence({ ...input, restoredMode: 'recreated' }).consistent, false)
  assert.equal(closeRestoreEvidence({ ...input, tabId: 99 }).consistent, false)
})
