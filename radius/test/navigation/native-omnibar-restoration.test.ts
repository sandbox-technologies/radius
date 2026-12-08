import assert from 'node:assert/strict'
import test from 'node:test'
import { getBrowserFocusIntent, requestBrowserFocus } from '@renderer/features/navigation/lib/browser-focus-intent'
import { RendererOmniboxSessionLifecycleService, type RendererOmniboxSessionOwner } from '@renderer/features/navigation/services/renderer-omnibox-session-lifecycle'

// Exercise the extracted owner rather than evaluating a callback that no longer
// exists in the React address bar. Main-prompt fencing has its own companion suite.
function prepareRestoration(hideOverlay = async () => true) {
  let focusCalls = 0
  const tasks: Array<() => void> = []
  const element = { isConnected: true, getBoundWebContentsId: () => 42, blur() {}, focus() {},
    focusGuest: () => { focusCalls++; return true } }
  const owner = (): RendererOmniboxSessionOwner => ({ token: {}, tabId: 42, webContentsId: 42,
    getContentViewElement: () => element, blurAddressInput() {}, notifyFocusChanged() {}, onCleanup() {} })
  const service = new RendererOmniboxSessionLifecycleService({ hideOverlay, schedule: callback => tasks.push(callback),
    reportError: (_message, error) => { throw error } })
  return { service, owner, focusCalls: () => focusCalls, flush: () => { for (const callback of tasks.splice(0)) callback() } }
}

test('late omnibar hide completion preserves the replacement session suspension', async () => {
  let finishHide!: (value: boolean) => void
  const runtime = prepareRestoration(() => new Promise(resolve => { finishHide = resolve }))
  runtime.service.begin(runtime.owner())
  const pending = runtime.service.hide('dismiss')
  const replacement = runtime.service.begin(runtime.owner()), intent = getBrowserFocusIntent()
  finishHide(true); await pending; runtime.flush()
  assert.equal(runtime.service.currentPromptId(), replacement.promptId)
  assert.equal(getBrowserFocusIntent(), intent)
  assert.equal(runtime.focusCalls(), 0)
  runtime.service.finish(replacement.promptId); runtime.flush()
  assert.equal(runtime.focusCalls(), 1)
})

test('cleanup without the matching prompt cannot consume another session suspension', () => {
  const runtime = prepareRestoration(), current = runtime.service.begin(runtime.owner())
  assert.equal(runtime.service.finish('not-the-current-prompt'), false)
  runtime.flush()
  assert.equal(runtime.service.currentPromptId(), current.promptId)
  assert.equal(runtime.focusCalls(), 0)
  runtime.service.finish(current.promptId, false)
})

test('a newer search still cancels a scheduled guest restoration', () => {
  const runtime = prepareRestoration(), current = runtime.service.begin(runtime.owner())
  runtime.service.finish(current.promptId)
  const replacementIntent = requestBrowserFocus(42, 'address-bar')
  runtime.flush()
  assert.equal(getBrowserFocusIntent(), replacementIntent)
  assert.equal(runtime.focusCalls(), 0)
})
