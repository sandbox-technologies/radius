import { onAppQuit } from '../../browser-runtime/window-lifetime'
import { app, dialog, ipcMain, webContents as webContentsModule, type WebContents, type WebFrameMain } from 'electron'
import { GlobalRampartPreview } from './global-preview'
import { updateRampartPreviewPolicy } from './preview-policy-state'
import { RAMPART_PREVIEW_POLICY_GET, RAMPART_PREVIEW_POLICY_CHANGED, RAMPART_PREVIEW_POLICY_APPLIED } from '../../../shared/rampart-preview'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createRampartPreview } from './preview-page'
import { createRampartMaskLayer } from './preview-mask'
import { createInvisibleInk } from './invisible-ink'
import { RampartModelService } from './model-service'
import { NativeTextPaintGateService } from './native-text-gate'
import { RADIUS_INTERACTION_DURATION_MS, RADIUS_INVISIBLE_INK_REVEAL_MS, RADIUS_INVISIBLE_INK_HOLD_MS, RADIUS_INVISIBLE_INK_CONCEAL_MS } from '../../../shared/ui-motion'

export const RAMPART_PREVIEW_WORLD = 12345
const STATE = 'globalThis.__radiusRampartPreview'
type Preview = { contents: WebContents; frame: WebFrameMain; token: string; cancellation: AbortController; timer?: ReturnType<typeof setTimeout>; busy: boolean; onNavigate: () => void; onDestroyed: () => void }

export class RampartPreviewService {
  private previews = new Map<number, Preview>()
  constructor(private model = new RampartModelService()) {}

  private async evaluate(preview: Preview, code: string) {
    const current = () => this.previews.get(preview.contents.id) === preview &&
      !preview.contents.isDestroyed() && preview.contents.mainFrame === preview.frame
    if (!current()) throw Error('Page changed')
    // WebContents queues evaluation while loading. Wait ourselves so navigation
    // or toggle-off can cancel ownership before any script is submitted.
    if (preview.contents.isLoadingMainFrame()) {
      await once(preview.contents, 'did-stop-loading', { signal: preview.cancellation.signal })
    }
    if (!current()) throw Error('Page changed')
    return preview.contents.executeJavaScriptInIsolatedWorld(RAMPART_PREVIEW_WORLD, [{ code }])
  }

  private owned(preview: Preview, expression: string) {
    return `${STATE}?.token === ${JSON.stringify(preview.token)} ? (${expression}) : undefined`
  }

  private async restore(preview: Preview) {
    if (preview.contents.isDestroyed()) return
    // Cleanup may also be queued. A token prevents it from disposing a later
    // preview, including one on a different document in the same WebContents.
    await preview.contents.executeJavaScriptInIsolatedWorld(RAMPART_PREVIEW_WORLD, [{ code:
      `if (${STATE}?.token === ${JSON.stringify(preview.token)}) { ${STATE}.dispose(); delete ${STATE} }; undefined`,
    }]).catch(() => {})
  }

  async toggle(contents: WebContents): Promise<void> {
    const previous = this.previews.get(contents.id)
    if (previous) {
      this.forget(previous)
      await this.restore(previous)
      return
    }
    if (contents.isDestroyed() || !/^https?:\/\//i.test(contents.getURL())) {
      throw Error('Open a website tab to use the Rampart preview.')
    }
    const preview: Preview = { contents, frame: contents.mainFrame, token: randomUUID(), cancellation: new AbortController(), busy: false,
      onNavigate: () => this.forget(preview), onDestroyed: () => this.forget(preview) }
    this.previews.set(contents.id, preview)
    contents.once('did-navigate', preview.onNavigate)
    contents.once('destroyed', preview.onDestroyed)
    contents.once('render-process-gone', preview.onDestroyed)
    try {
      await this.evaluate(preview, `${STATE}?.dispose(); ${STATE}=Object.assign((${createRampartPreview.toString()})(((${createRampartMaskLayer.toString()})(${RADIUS_INTERACTION_DURATION_MS}, ${createInvisibleInk.toString()}, ${RADIUS_INVISIBLE_INK_REVEAL_MS}, ${RADIUS_INVISIBLE_INK_HOLD_MS}, ${RADIUS_INVISIBLE_INK_CONCEAL_MS}))), { token: ${JSON.stringify(preview.token)} }); undefined`)
      if (this.previews.get(contents.id) === preview) await this.scan(preview)
      else await this.restore(preview)
    } catch {
      const current = this.previews.get(contents.id) === preview
      this.forget(preview)
      await this.restore(preview)
      if (!current) return
      throw Error('The Rampart preview could not start on this page.')
    }
  }

  private async scan(preview: Preview): Promise<void> {
    if (this.previews.get(preview.contents.id) !== preview || preview.busy) return
    preview.busy = true
    let revision: number | undefined
    let backlog = false
    try {
      const snapshot = await this.evaluate(preview, this.owned(preview, `${STATE}.next()`)) as { revision: number; texts: string[] } | null
      backlog = true
      if (snapshot && this.previews.get(preview.contents.id) === preview) {
        revision = snapshot.revision
        const results = await this.model.classify(snapshot.texts)
        if (this.previews.get(preview.contents.id) !== preview) return
        await this.evaluate(preview, this.owned(preview, `${STATE}.apply(${snapshot.revision}, ${JSON.stringify(results)})`))
      }
    } catch {
      backlog = false
      if (this.previews.get(preview.contents.id) === preview) {
        await this.evaluate(preview, this.owned(preview, `${STATE}.fail(${revision})`)).catch(() => {})
      }
    } finally {
      preview.busy = false
      if (this.previews.get(preview.contents.id) === preview) {
        // Yield between batches without adding 250 ms of artificial latency to
        // every request. Idle waits live in the renderer; back off on errors.
        preview.timer = setTimeout(() => { void this.scan(preview) }, backlog ? 0 : 250)
      }
    }
  }

  private forget(preview: Preview): void {
    if (this.previews.get(preview.contents.id) !== preview) return
    this.previews.delete(preview.contents.id); clearTimeout(preview.timer)
    preview.cancellation.abort()
    preview.contents.removeListener('did-navigate', preview.onNavigate)
    preview.contents.removeListener('destroyed', preview.onDestroyed)
    preview.contents.removeListener('render-process-gone', preview.onDestroyed)
    if (!this.previews.size) this.model.stop()
  }

  stop(): void {
    for (const preview of this.previews.values()) this.forget(preview)
    this.model.stop()
  }
}

const previewService = new RampartPreviewService()
const nativeModel = new RampartModelService()
const nativeGate = new NativeTextPaintGateService(nativeModel)
// Warm the local runtime while the opted-in dev app opens, before the user
// activates text withholding on their first page. No page content is read.
if (process.env.RADIUS_RAMPART_NATIVE_TEXT_GATE === '1') {
  void app.whenReady().then(() => nativeModel.classify([])).catch(() => {})
}
onAppQuit(app, () => {
  previewService.stop()
  void nativeGate.stop().catch(() => {})
})
type GlobalGateModule = typeof webContentsModule & {
  setBrowserTextPaintGateEnabled?: (enabled: boolean) => number[]
}
type BrowserContents = WebContents & {
  isBrowserTab?: () => boolean
  getLastWebPreferences?: () => { textPaintGate?: boolean } | null
}
const rendererPolicies = new Map<number, { generation: number; resolve: () => void; reject: (error: Error) => void }>()
const policyRenderers = new Set<number>()
const globalPreview = new GlobalRampartPreview({
  installPolicy(enabled) {
    const install = (webContentsModule as GlobalGateModule).setBrowserTextPaintGateEnabled
    if (!install) throw Error('This Electron build needs the browser-wide text paint gate. Rebuild the fork before enabling preview.')
    return install(enabled)
  },
  contents: id => webContentsModule.fromId(id) ?? undefined,
  enable: contents => nativeGate.enable(contents),
  disable: contents => nativeGate.disable(contents),
  async publish(policy, waitForAcknowledgements) {
    updateRampartPreviewPolicy(policy)
    await Promise.all([...policyRenderers].map(id => {
      // Superseding a policy also releases its waiters. The global generation
      // check prevents an abandoned activation from installing afterward.
      rendererPolicies.get(id)?.resolve()
      const contents = webContentsModule.fromId(id)
      if (!contents || contents.isDestroyed()) { policyRenderers.delete(id); return }
      if (!waitForAcknowledgements) {
        // The native policy is already off. An unreachable shell must not
        // prevent responsive windows from disabling; reconnect reads state.
        try { contents.send(RAMPART_PREVIEW_POLICY_CHANGED, policy) } catch { /* Renderer unavailable. */ }
        return
      }
      return new Promise<void>((resolve, reject) => {
        const onDestroyed = () => { policyRenderers.delete(id); finish() }
        const timer = setTimeout(() => {
          cleanup()
          reject(Error('A browser window did not clear its cached previews. Preview was not enabled.'))
        }, 5000)
        const cleanup = () => { clearTimeout(timer); contents.removeListener('destroyed', onDestroyed); rendererPolicies.delete(id) }
        const finish = () => { cleanup(); resolve() }
        rendererPolicies.set(id, { generation: policy.generation, resolve: finish, reject })
        contents.once('destroyed', onDestroyed)
        contents.send(RAMPART_PREVIEW_POLICY_CHANGED, policy)
      })
    }))
  },
  onError: error => console.error('[rampart] A tab remains protected but its model consumer is unavailable:', error),
})
ipcMain.on(RAMPART_PREVIEW_POLICY_GET, event => {
  policyRenderers.add(event.sender.id)
  event.returnValue = globalPreview.state()
})
ipcMain.on(RAMPART_PREVIEW_POLICY_APPLIED, (event, generation) => {
  const pending = rendererPolicies.get(event.sender.id)
  if (pending && pending.generation === generation) pending.resolve()
})
function attachBrowserContents(contents: WebContents) {
  if (contents.isDestroyed()) return
  if ((contents as BrowserContents).isBrowserTab?.() || (contents as BrowserContents).getLastWebPreferences?.()?.textPaintGate) {
    globalPreview.attach(contents)
  }
}
app.on('web-contents-created', (_event, contents) => {
  // A native holder finishes construction after creating its main-process wrapper.
  queueMicrotask(() => attachBrowserContents(contents))
  contents.on('did-finish-load', () => attachBrowserContents(contents))
})
export async function toggleRampartPreview(_contents?: WebContents): Promise<void> {
  try {
    if (!(webContentsModule as GlobalGateModule).setBrowserTextPaintGateEnabled) {
      throw Error('Browser-wide Rampart preview requires the updated Electron fork.')
    }
    if (_contents) globalPreview.attach(_contents)
    await globalPreview.toggle()
  } catch (error) {
    await dialog.showMessageBox({ type: 'info', title: 'Rampart redaction preview',
      message: error instanceof Error ? error.message : 'Preview unavailable.' })
  }
}
