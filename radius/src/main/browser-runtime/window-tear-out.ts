import { randomUUID } from 'node:crypto'
import type { BrowserWindowModel } from '@inspector/browser-runtime'
import type { NativeBrowserShellIntent } from '@shared/native-shell/contracts'
import { NativeBrowserShellTabTearOutService, type NativeBrowserShellTabTearOutActions } from '@shared/tabs/native-tab-tearout-service'
import type { TearOutTabSnapshot } from '@shared/tabs/tab-tearout'
import type { MainTabTearOutPreviewPort } from '../features/tabs/tab-tearout'

type Intent = Extract<NativeBrowserShellIntent, { action: 'tab-tear-out' }>
export interface WindowTearOutPort {
  read(): BrowserWindowModel
  authorize(): () => boolean
  preview: MainTabTearOutPreviewPort
}

/** AppKit supplies pointer intent; native capture supplies the transferred IDs.
 * Neither preview allocation nor native ownership waits for a host document. */
export class WindowTearOutService {
  private disposed = false
  private readonly gestures = new NativeBrowserShellTabTearOutService()
  private readonly previews = new Map<string, { ids: number[]; authorized: () => boolean }>()
  constructor(private readonly port: WindowTearOutPort) {}

  dispose(): void {
    this.disposed = true
    this.gestures.dispose()
    for (const id of this.previews.keys()) void Promise.resolve(
      this.port.preview.cancel({ previewSessionId: id, mode: 'discard' })).catch(() => {})
    this.previews.clear()
  }

  private tab(model: BrowserWindowModel, id: number): TearOutTabSnapshot {
    const tab = model.states.find(tab => tab.id === id)
    if (!tab || !model.ids.includes(id)) throw Error('The native drag source is no longer owned by this window')
    return { tabId: id, webContentsId: id, active: model.activeTabId === id,
      title: tab.title ?? '', url: tab.url ?? '', favicons: tab.favicons ?? [] }
  }

  private current(id: string) {
    const preview = this.previews.get(id)
    if (this.disposed || !preview || !preview.authorized()) throw Error('The native drag is no longer authorized')
    return preview
  }

  private readonly actions: NativeBrowserShellTabTearOutActions = {
    beginTabTearOutPreview: async (tabId, pointer, tabRect, options) => {
      const authorized = this.port.authorize()
      if (this.disposed || !authorized()) throw Error('Native drag is not authorized')
      const response = await this.port.preview.begin({ ...options, pointer, tabRect, tab: this.tab(this.port.read(), tabId) })
      if (response.cancelled || !response.previewSessionId) return null
      if (this.disposed || !authorized()) {
        await this.port.preview.cancel({ previewSessionId: response.previewSessionId, mode: 'discard' })
        throw Error('Native drag authorization changed during capture')
      }
      const ids = response.sourceTabIds
      if (!ids?.length || new Set(ids).size !== ids.length || !ids.includes(tabId)) {
        await this.port.preview.cancel({ previewSessionId: response.previewSessionId, mode: 'discard' })
        throw Error('The native drag did not capture its source collection')
      }
      this.previews.set(response.previewSessionId, { ids: [...ids], authorized })
      return response
    },
    updateTabTearOutPreview: async (id, pointer, options) => {
      this.current(id)
      this.port.preview.update({ ...options, pointer, previewSessionId: id })
    },
    cancelTabTearOutPreview: async (id, options) => {
      this.previews.delete(id)
      await this.port.preview.cancel({ ...options, previewSessionId: id })
    },
    commitTabTearOut: async (id, tabId) => {
      const { ids, authorized } = this.current(id), model = this.port.read()
      const tabs = ids.map(id => this.tab(model, id))
      if (!authorized()) throw Error('Native drag authorization changed')
      try {
        await this.port.preview.commit({ previewSessionId: id, tab: this.tab(model, tabId), tabs,
          sourceRevision: model.revision, closeSourceWindow: ids.length === model.ids.length,
          transferToken: randomUUID() })
      } finally { this.previews.delete(id) }
    },
  }

  async execute(command: string, argument: unknown): Promise<unknown> {
    if (this.disposed || command !== 'intent' || !argument || typeof argument !== 'object') throw Error('Invalid native drag command')
    const intent = argument as Intent
    if (intent.action !== 'tab-tear-out' || !['begin', 'update', 'commit', 'cancel'].includes(intent.phase)
      || typeof intent.operationId !== 'string' || !intent.operationId || intent.operationId.length > 256
      || !Number.isSafeInteger(intent.tabId) || intent.tabId <= 0
      || !Number.isSafeInteger(intent.sequence) || intent.sequence < 0
      || !intent.pointer || ![intent.pointer.x, intent.pointer.y].every(Number.isFinite)
      || !intent.tabRect || ![intent.tabRect.x, intent.tabRect.y, intent.tabRect.width, intent.tabRect.height].every(Number.isFinite)
      || intent.tabRect.width < 0 || intent.tabRect.height < 0) throw Error('Invalid native drag intent')
    const result = await this.gestures.handle(intent, this.actions)
    if (result.status !== 'accepted') throw Error(result.message)
    return result
  }
}
