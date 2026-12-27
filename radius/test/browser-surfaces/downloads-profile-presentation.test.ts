import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

import { formatDownloadEta } from '../../src/shared/downloads/eta.ts'

type Action = { type: string; id?: string }
type Snapshot = { downloads: { id: string }[] }
function harness(swift: boolean) {
  const messages: { owner: number; channel: string }[] = []
  const window = (id: number) => {
    const sender = Object.assign(new EventEmitter(), { id: id + 10, isDestroyed: () => false,
      send: (channel: string) => { messages.push({ owner: id, channel }) } })
    return Object.assign(new EventEmitter(), { id, webContents: sender, isDestroyed: () => false, getNativeWindowHandle: () => Buffer.alloc(8, id) })
  }
  const a = window(1), b = window(2), host = window(3)
  const windows = [a, b, host]
  const inactive = new Set<number>()
  const deactivations = new Map<number, Set<() => void>>()
  const callbacks: ((action: Action) => void)[] = []
  const shown: Snapshot[] = [], updated: Snapshot[] = []
  const closeModes: (boolean | undefined)[] = []
  const cleared: unknown[] = []
  const deferred = new Map<string, () => void>()
  let delayIcons = false, closes = 0, visible = false
  const items = new Map<string, ReturnType<typeof item>[]>()
  function item(id: string) {
    return { id, filename: `${id}.txt`, lifecycleStage: 'completed', state: 'completed', status: 'complete',
      capabilities: {}, progress: { fraction: 1 }, savePath: '' }
  }
  items.set('a', [item('a')]); items.set('b', [item('b')])
  const show = (snapshot: Snapshot, callback: (action: Action) => void) => { shown.push(snapshot); callbacks.push(callback); visible = true; return true }
  const close = (immediate?: boolean) => { closeModes.push(immediate); closes++; visible = false; return true }
  const subscriptions = new Set<() => void>()
  const bridge = {
    isAvailable: () => true, isVisible: () => visible,
    showPopover: (snapshot: Snapshot, _x: number, _y: number, cb: { onAction: (action: Action) => void }, parentHandle: Buffer) => {
      assert.deepEqual(parentHandle, host.getNativeWindowHandle())
      return show(snapshot, cb.onAction)
    },
    closePopover: close, updatePopover: (snapshot: Snapshot) => { updated.push(snapshot); return true },
  }
  const dependencies: Record<string, unknown> = {
    electron: { BrowserWindow: {
      fromWebContents: (sender: unknown) => windows.find(w => w.webContents === sender) ?? null,
      fromId: (id: number) => windows.find(w => w.id === id), getFocusedWindow: () => host,
    } },
    '@main/features/profiles/window-manager/profile-space-presentation': {
      profileSpaceHost: () => host, activeProfileSpaceWindow: (w: typeof a) => inactive.has(w.id) ? host : w,
      onProfileSpaceDeactivated: (w: typeof a, callback: () => void) => {
        const set = deactivations.get(w.id) ?? new Set(); set.add(callback); deactivations.set(w.id, set)
        return () => set.delete(callback)
      },
    },
    '@shared/downloads/contracts': { DOWNLOADS_NATIVE_VIEW_ALL_EVENT: 'view-all', DOWNLOADS_NATIVE_CLEARED_EVENT: 'cleared', DOWNLOADS_NATIVE_POPOVER_CLOSED_EVENT: 'closed' },
    '@shared/downloads/eta': { formatDownloadEta },
    '@shared/downloads/visibility': { getVisibleTrayDownloads: (value: unknown) => value, isActiveDownload: () => false },
    './native-downloads-bridge': { createMacNativeDownloadsBridge: () => bridge },
    './native-downloads-presenter': { presentNativeDownloadsPopover: (options: Record<string, () => boolean>) => {
      const kind = swift ? 'swift' : 'preview'; return options[kind]?.() ? kind : null
    } },
    '@main/features/native-shell/native-browser-shell': { getNativeBrowserShellIdForWebContents: () => 'source-shell' },
    '@main/features/native-shell/native-browser-shell-bridge': { getNativeBrowserShellBridge: () => ({
      isDownloadsPopoverAvailable: () => true, isDownloadsPopoverVisible: () => visible,
      showDownloadsPopover: (_shell: string, snapshot: Snapshot, callback: (action: Action) => void) => show(snapshot, callback),
      hideDownloadsPopover: close, updateDownloadsPopover: (_shell: string, snapshot: Snapshot) => { updated.push(snapshot); return true },
    }) },
    './download-service': { downloadService: {
      list: (scope: string) => items.get(scope) ?? [], clear: (scope: unknown) => cleared.push(scope),
      getFileIconDataUrl: (id: string) => delayIcons ? new Promise(resolve => deferred.set(id, () => resolve(''))) : Promise.resolve(''),
      subscribe: (callback: () => void) => { subscriptions.add(callback); return () => subscriptions.delete(callback) },
    } },
  }
  const code = ts.transpileModule(readFileSync(resolve(import.meta.dirname,
    '../../src/main/features/downloads/native-downloads-popover-router.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const exports: { nativeDownloadsPopoverRouter?: {
    show(sender: unknown, x: number, y: number, scope: string): Promise<{ success: boolean }>
    close(sender?: unknown): { success: boolean }; flushUpdate(): Promise<void>
  } } = {}
  runInNewContext(code, { exports, process: { platform: 'darwin', env: {} }, console, setTimeout, clearTimeout,
    require: (name: string) => { assert.ok(name in dependencies, name); return dependencies[name] } })
  const router = exports.nativeDownloadsPopoverRouter!
  return { a, b, host, router, shown, updated, callbacks, messages, cleared, subscriptions, closeModes,
    show: (w = a, scope = 'a') => router.show(w.webContents, 0, 0, scope),
    delay: (value: boolean) => { delayIcons = value }, release: (id: string) => { assert(deferred.has(id)); deferred.get(id)!() },
    replace: (scope: string, id: string) => items.set(scope, [item(id)]),
    deactivate: (w = a) => { inactive.add(w.id); for (const cb of [...(deactivations.get(w.id) ?? [])]) cb() },
    get closes() { return closes }, get visible() { return visible } }
}

for (const swift of [false, true]) {
  const label = swift ? 'Swift' : 'preview'
  test(`${label}: downloads reject inactive or unowned senders without using the focused profile`, async () => {
    const h = harness(swift)
    h.deactivate()
    assert.equal((await h.show()).success, false)
    assert.equal((await h.router.show({}, 0, 0, 'a')).success, false)
    assert.equal(h.shown.length, 0)
  })
  test(`${label}: switching profiles closes downloads and unregisters listeners`, async () => {
    const h = harness(swift)
    await h.show()
    h.deactivate()
    assert.equal(h.visible, false)
    if (!swift) assert.equal(h.closeModes.at(-1), true)
    assert.equal(h.subscriptions.size, 0)
  })
  test(`${label}: view-all targets the logical owner, not the focused host`, async () => {
    const h = harness(swift)
    await h.show(h.b, 'b')
    h.callbacks[0]({ type: 'view-all' })
    assert.equal(h.messages[0].owner, h.b.id)
    h.router.close()
  })
  test(`${label}: superseded async show cannot replace the new profile popover`, async () => {
    const h = harness(swift)
    h.delay(true); const first = h.show()
    h.delay(false); await h.show(h.b, 'b')
    h.release('a')
    assert.equal((await first).success, false)
    assert.equal(h.shown.length, 1)
    assert.equal(h.shown[0].downloads[0].id, 'b')
    h.router.close()
  })
  test(`${label}: stale action or close request cannot clear or close a newer profile`, async () => {
    const h = harness(swift)
    await h.show(); const stale = h.callbacks[0]
    await h.show(h.b, 'b'); const closes = h.closes
    stale({ type: 'clear' }); stale({ type: 'popover-closed' })
    h.router.close(h.a.webContents)
    assert.equal(h.cleared.length, 0)
    assert.equal(h.closes, closes)
    assert.equal(h.visible, true)
    h.router.close()
  })
  test(`${label}: delayed updates cannot modify a replacement popover`, async () => {
    const h = harness(swift)
    await h.show(); h.replace('a', 'a-next'); h.delay(true)
    const update = h.router.flushUpdate()
    h.delay(false); await h.show(h.b, 'b')
    h.release('a-next'); await update
    assert.equal(h.updated.length, 0)
    h.router.close()
  })
  test(`${label}: close invalidates a pending icon lookup and prevents reopening`, async () => {
    const h = harness(swift)
    h.delay(true); const pending = h.show()
    h.router.close(); h.release('a')
    assert.equal((await pending).success, false)
    assert.equal(h.shown.length, 0)
  })
}
