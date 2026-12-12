import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { JSDOM, VirtualConsole } from 'jsdom'
import { browserPageHelperFactory } from '../../src/main/features/browser-harness/page-session/helper-source.ts'
import { getBrowserPageSession, releaseBrowserPageSession } from '../../src/main/features/browser-harness/page-session/index.ts'

import { noteBrowserInputDispatch } from '../../src/main/features/browser-harness/page-session/operation-scope.ts'
import { createBrowserRunLocator } from '../../src/main/features/browser-harness/user-runtime/locators/builder.ts'
import { createConstraintStore } from '../../src/main/features/browser-harness/user-runtime/constraint-store.ts'
import { describePartialCell } from '../../src/main/features/browser-harness/user-runtime/partial-cell.ts'
import { runBrowserHarnessCode } from '../../src/main/features/browser-harness/user-runtime/main.ts'



let id = 990040
async function fixture(html: string, run: (f: any) => Promise<void>) {
  const console = new VirtualConsole()
  console.on('jsdomError', () => {})
  const dom = new JSDOM(`<!doctype html>${html}`, { url: 'https://fixture.test/', virtualConsole: console })
  const globals = globalThis as Record<string, unknown>
  const previous = new Map<string, unknown>()
  for (const key of ['window', 'document', 'location', 'CSS', 'Element', 'Node', 'HTMLElement', 'HTMLInputElement', 'HTMLLabelElement', 'HTMLDetailsElement', 'Event', 'InputEvent', 'KeyboardEvent', 'MouseEvent', 'CustomEvent']) {
    previous.set(key, globals[key])
    globals[key] = key === 'window' ? dom.window : (dom.window as any)[key]
  }
  dom.window.Element.prototype.getBoundingClientRect = () => ({ x: 10, y: 10, width: 100, height: 20, top: 10, left: 10, right: 110, bottom: 30, toJSON() {} })
  const doc = dom.window.document
  Object.defineProperty(doc, 'elementFromPoint', { value: () => doc.querySelector('button, input'), configurable: true })
  const wc = Object.assign(new EventEmitter(), { id: ++id, isDestroyed: () => false, getZoomFactor: () => 1, getURL: () => 'https://fixture.test/', getTitle: () => 'Fixture', debugger: Object.assign(new EventEmitter(), { isAttached: () => false }) }) as any
  const helper = browserPageHelperFactory() as any
  const session = getBrowserPageSession(wc)
  ;(session as any).helper.callHelper = async (method: string, args: any[] = []) => helper[method](...args)
  const locator = (selector: string) => createBrowserRunLocator(wc, { kind: 'css', value: selector }) as any
  try { await run({ dom, doc, wc, helper, session, locator }) }
  finally {
    releaseBrowserPageSession(wc)
    dom.window.close()
    for (const [key, value] of previous) globals[key] = value
  }
}



import { classifyConstraintEvidence, mergeEvidence } from '../../src/main/features/browser-harness/user-runtime/constraint-evidence.ts'


import { createOperationReview } from '../../src/main/features/browser-harness/user-runtime/operation-review.ts'
import { shouldObserveAfterAction } from '../../src/main/features/browser-harness/user-runtime/after-action.ts'
import { evaluateFinalCheck, applyCheckpointToReleaseGuard, installReleaseGate } from '../../src/main/features/browser-harness/user-runtime/release-gate.ts'


const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
function runtimeOptions(f: any, code: string, overrides: any = {}) {
  return {
    code, timeoutMs: 1000, wc: f.wc,
    context: { identity: { conversationId: `claude-audit-${f.wc.id}` } },
    helpers: {}, actionTraceMode: 'off',
    getDomSummary: async () => ({}), getVisibleDom: async () => ({}), getObservation: async () => ({}),
    captureScreenshot: async () => ({}), captureTargetDelta: async () => ({}), ...overrides,
  } as any
}

test('browser_run can attest to signed-in access on the observed page', async () => {
  await fixture('<p>Signed in</p>', async (f) => {
    const saved: unknown[] = []
    const rememberAccount = (input: unknown) => { saved.push(input); return true }
    const result = await runBrowserHarnessCode(runtimeOptions(f,
      'return tab.rememberAccount({ expectedUrl: "https://fixture.test/", accountLabel: "@work" })',
      { rememberAccount },
    ))
    assert.equal(result.ok, true)
    assert.deepEqual(result.result, { remembered: true })
    assert.deepEqual(saved, [{ expectedUrl: 'https://fixture.test/', accountLabel: '@work' }])

    const unbound = await runBrowserHarnessCode(runtimeOptions(f, 'return tab.rememberAccount({ accountLabel: "@work" })', { rememberAccount }))
    assert.equal(unbound.ok, false)
    assert.equal(saved.length, 1)
  })
})

test('969.1: successful runtime returns observed facts but folds them into constraints after fencing user continuations', async () => {
  await fixture('<p>Fixture</p>', async (f) => {
    f.session.pageFacts = async () => ({ url: f.wc.getURL(), appliedFilters: [{ label: 'Black' }] })
    const result: any = await runBrowserHarnessCode(runtimeOptions(f, 'tab.constraints(["color black"]); return 1'))
    assert.equal(result.ok, true)
    assert.equal(result.observed.appliedFilters[0].label, 'Black')
    assert.deepEqual(result.taskConstraints.pageEvidence.filter, ['color black'])
    assert.deepEqual(result.taskConstraints.unmet, [])
  })
})

test('969.2: opaque-origin navigation invalidates prior proof without throwing', () => {
  const previous = classifyConstraintEvidence('color black', { url: 'https://fixture.test/search', appliedFilters: [{ label: 'Black' }] })
  assert.equal(previous.kind, 'filter')
  for (const url of ['about:blank', 'data:text/html,hello', 'file:///tmp/test.html', 'chrome-error://chromewebdata/']) {
    const next = classifyConstraintEvidence('color black', { url })
    assert.equal(mergeEvidence(previous, next).kind, 'unobserved')
    assert.equal(mergeEvidence(previous, next).invalidated, true)
  }
})

test('969.3: post-cell page-facts collection shares the 50ms response budget', async () => {
  await fixture('<p>Fixture</p>', async (f) => {
    f.session.pageFacts = async () => { await pause(180); return { url: f.wc.getURL() } }
    const start = Date.now()
    const result: any = await runBrowserHarnessCode(runtimeOptions(f, 'return 1', { timeoutMs: 50 }))
    assert.equal(result.ok, true)
    assert.ok(Date.now() - start < 150)
    assert.equal(result.observed, undefined)
  })
})

test('969.4: zero minimum is neutral for an upper-only price constraint', () => {
  const grade = (params: Array<[string, string]>) => classifyConstraintEvidence('price under $50', { url: 'https://fixture.test/', urlParams: params.map(([key, value]) => ({ key, value })) })
  assert.equal(grade([['price_max', '50']]).kind, 'filter')
  assert.equal(grade([['price_min', '0'], ['price_max', '50']]).kind, 'filter')
})

test('969.5: a later route timeout returns the earlier inspected page and failed remainder', async () => {
  await fixture('<p>Fixture</p>', async (f) => {
    let url = 'https://fixture.test/start'
    const inspected: string[] = []
    f.wc.getURL = () => url
    f.session.inspectPage = async () => { inspected.push(url); return { url, title: 'Fixture' } }
    f.session.pageFacts = async () => ({ url })
    f.session.evaluatePageFunction = async () => ({ href: url, title: 'Fixture', readyState: 'complete', nodes: 3, textLength: 7 })
    f.session.axSnapshot = async () => ({ text: 'Fixture', mode: 'full', changed: 1 })
    const result: any = await runBrowserHarnessCode(runtimeOptions(f, 'return await tab.inspectRoutes({ urls: ["https://fixture.test/first", "https://fixture.test/slow"], restoreStartUrl: false })', {
      timeoutMs: 10000,
      gotoUrl: async (next: string) => { if (next.endsWith('/slow')) throw new Error('tab.inspectRoutes.goto timed out'); url = next },
    }))
    assert.deepEqual(inspected, ['https://fixture.test/first'])
    assert.equal(result.ok, true)
    assert.equal(result.result.pages.length, 1)
    assert.deepEqual(result.result.incomplete.skipped, ['https://fixture.test/slow'])
  })
})

test('969.6: a bounded receipt list and progress summary retain a final click after an observed earlier click', async () => {
  const review = createOperationReview(() => 'https://fixture.test/', { calls: 100, chars: 50000 })
  const api = review.wrap({ tab: { click: async () => { noteBrowserInputDispatch('Input.dispatchMouseEvent') }, ax: { get: async () => ({}) }, title: async () => 'Fixture' } })
  await review.run(async () => {
    await api.tab.click(); await api.tab.ax.get()
    for (let i = 0; i < 98; i++) await api.tab.title()
    await api.tab.click()
  })
  assert.equal(review.snapshot().dropped, 1)
  assert.equal(shouldObserveAfterAction(review.snapshot().operations, 2, review.snapshot().progress), true)
})

test('969.7: a weak-evidence final notice does not disable deferral for a later red checkpoint', async () => {
  const guard: any = { decisiveFailed: false, decisivePassed: true, releaseDeferred: false, gateSatisfied: false }
  const store: any = { snapshot: () => ({ unmet: ['color black'], pageEvidence: { weak: [{ constraint: 'color black', evidence: 'search-only' }] } }) }
  assert.ok(evaluateFinalCheck({ releaseGuard: guard, constraintStore: store, mode: 'veto-only' }))
  applyCheckpointToReleaseGuard(guard, { decisive: true, ok: false } as any)
  let released = 0
  const tabs: any = { release: async () => { released++; return { released: true } } }
  installReleaseGate({ tabs, releaseGuard: guard, mode: 'veto-only' })
  assert.equal((await tabs.release()).released, false)
  assert.equal(released, 0)
  assert.equal((await tabs.release()).released, true)
})

test('969.10: evidence mode caps screenshot work before evidence collection', async () => {
  await fixture('<p>Fixture</p>', async (f) => {
    f.session.pageFacts = async () => ({ url: f.wc.getURL() })
    f.session.getViewport = async () => ({ width: 800, height: 600 })
    let captures = 0
    const result: any = await runBrowserHarnessCode(runtimeOptions(f, 'for (let i = 0; i < 201; i++) await tab.goto("https://fixture.test/"); return 1', {
      timeoutMs: 10000, actionTraceMode: 'evidence', gotoUrl: async () => {},
      captureScreenshot: async () => { captures++; return {} },
    }))
    assert.equal(result.ok, true)
    assert.equal(result.actionTrace.length, 200)
    assert.equal(captures, 200)
    assert.equal(result.actionTraceDropped, 1)
  })
})

test('969.3: failed cells do not start an AX read after the evidence budget is exhausted', async () => {
  await fixture('<p>Fixture</p>', async (f) => {
    let views = 0
    f.session.evaluatePageFunction = async () => ({ href: f.wc.getURL(), title: 'Fixture', readyState: 'complete', nodes: 3, textLength: 7 })
    f.session.axSnapshot = async () => { views++; return { text: 'Fixture', mode: 'full', changed: 1 } }
    const start = Date.now()
    const result: any = await runBrowserHarnessCode(runtimeOptions(f, 'await tab.goto("https://fixture.test/"); throw new Error("stop")', { timeoutMs: 50, gotoUrl: async () => {} }))
    assert.equal(result.ok, false)
    assert.equal(views, 0)
    assert.ok(Date.now() - start < 150)
    assert.equal(result.afterAction, undefined)
  })
})


test('host evidence cannot revive stale user coverage or overwrite a newer cell', () => {
  const session: any = { cellEpoch: 1, taskConstraints: [], staleCellNotices: [] }
  let active = true
  const guard: any = { epoch: 1, isCurrent: () => active, noteStale: () => {} }
  const store = createConstraintStore(session, guard)
  store.declare(['color black'])
  active = false
  store.observe({ appliedFilters: [{ label: 'Black' }] })
  store.cover(['color black'])
  assert.equal(store.snapshot()!.met, 0)
  store.observeHost({ appliedFilters: [{ label: 'Black' }] })
  assert.equal(store.snapshot()!.met, 1)
  session.cellEpoch = 2
  store.observeHost({ availableFilters: [{ label: 'Black' }] })
  assert.equal(store.snapshot()!.met, 1)
})

test('bounds reject nonneutral extra limits and malformed historical scopes', () => {
  const grade = (constraint: string, params: Array<[string, string]>) => classifyConstraintEvidence(constraint, { urlParams: params.map(([key, value]) => ({ key, value })) }).kind
  assert.equal(grade('price under $50', [['price_min', '10'], ['price_max', '50']]), 'approximate')
  assert.equal(grade('temperature under 50', [['temperature_min', '0'], ['temperature_max', '50']]), 'approximate')
  assert.equal(grade('price over $50', [['price_min', '50'], ['price_max', '10000']]), 'approximate')
  assert.equal(mergeEvidence({ kind: 'filter', scope: 'nullblank' }, { kind: 'unobserved', scope: 'https://fixture.test/item' }).invalidated, true)
})

test('progress survives receipt eviction even when the last action is followed by hundreds of reads', async () => {
  const review = createOperationReview(() => 'https://fixture.test/', { calls: 5, chars: 5000 })
  const api = review.wrap({ tab: { click: async () => {}, title: async () => 'Fixture', innerText: async () => { throw new Error('read failed') }, ax: { get: async () => ({}) } } })
  await review.run(async () => {
    await api.tab.click()
    await api.tab.ax.get()
    await api.tab.click()
    for (let i = 0; i < 150; i++) await api.tab.title()
    await assert.rejects(api.tab.innerText())
  })
  const snapshot = review.snapshot()
  assert.equal(snapshot.operations.length, 5)
  assert.equal(snapshot.dropped, 149)
  assert.equal(shouldObserveAfterAction(snapshot.operations, 0, snapshot.progress), true)
  const partial = describePartialCell([...snapshot.progress.recentActions, snapshot.progress.lastFailure!], 'read failed', snapshot.progress.completedActionCount)
  assert.equal(partial!.completedActions.length, 2)
  assert.match(partial!.message, /2 actions completed/)
})
