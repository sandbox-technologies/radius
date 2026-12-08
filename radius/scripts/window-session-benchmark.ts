import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { BrowserWindowSession } from '../../packages/browser-runtime/src/session'
import type { BrowserWindowModel } from '../../packages/browser-runtime/src/contracts'

// CPU-only attribution, not a substitute for native input-to-frame benchmarks.
// Include both duplicate observations and real changes at the same tab counts.
const scenarios = []
for (const tabCount of [1, 30, 40, 70]) {
  for (const kind of ['unchanged', 'title', 'activation'] as const) {
    let model: BrowserWindowModel = {
      revision: 1, layoutRevision: 1, ids: Array.from({ length: tabCount }, (_, i) => i + 1), activeTabId: 1,
      states: Array.from({ length: tabCount }, (_, i) => ({ id: i + 1,
        title: `Document ${i}`, url: `https://example.test/page/${i}`, loading: false,
        materialized: true, pinned: i < 2, canGoBack: true, canGoForward: false,
        metadata: { radius: { tabExtras: { projectPath: '/test/project', projectLabel: 'Benchmark',
          chatPageContext: { chatId: `chat-${i}`, page: { url: `https://example.test/page/${i}` } } } } },
      })),
      groups: [], layout: { slots: Array.from({ length: tabCount }, (_, i) => ({
        id: `slot-${i + 1}`, root: { kind: 'leaf', id: `cell-${i + 1}`, tabId: i + 1 },
      })), activeSlotId: 'slot-1', focusedCellId: 'cell-1' },
    }
    let notify = () => {}, changes = 0, reads = 0
    const runtime = new BrowserWindowSession({
      read: () => { reads++; return model },
      observe: changed => { notify = changed; return () => {} }, execute: async () => {},
    })
    runtime.start()
    runtime.subscribe(event => { if (event.type === 'change') changes++ })
    const samples: number[] = []
    for (let i = 0; i < 700; i++) {
      if (kind === 'title') model = { ...model, revision: model.revision + 1,
        states: model.states.map((tab, index) => index === 0 ? { ...tab, title: `Update ${i}` } : tab) }
      if (kind === 'activation') {
        const id = i % tabCount + 1
        model = { ...model, revision: model.revision + 1, activeTabId: id,
          layout: { ...model.layout, activeSlotId: `slot-${id}`, focusedCellId: `cell-${id}` } }
      }
      const start = performance.now(); notify(); const ms = performance.now() - start
      if (i >= 200) samples.push(ms)
    }
    assert.equal(reads, 701)
    assert.equal(changes, kind === 'unchanged' ? 0 : 700)
    assert.equal(runtime.getSnapshot().model.ids.length, tabCount)
    const sorted = [...samples].sort((a,b) => a-b)
    scenarios.push({ tabCount, kind, samples, medianMs: (sorted[249] + sorted[250]) / 2, p95Ms: sorted[474], changes, reads })
    runtime.dispose()
  }
}
console.log(JSON.stringify({ schemaVersion: 1, runtime: process.version,
  scope: 'CPU-only session publisher; excludes native read, UI, IPC and frames; 200 warmups and 500 samples per case', scenarios }))
