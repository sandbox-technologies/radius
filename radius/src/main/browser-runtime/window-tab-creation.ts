import { randomUUID } from 'node:crypto'
import { FOCUSED_NEWTAB_URL } from '@shared/internal-pages/urls'
import { electronWindowDriver, type NativeSessionWindow, type WindowSessionPolicy } from './electron-window-driver'
import { prepareWindowCreationUrl } from './split-url-policy'
import { browserShellMetadataWithTabExtras, browserShellTabExtrasFromMetadata } from '@shared/tabs/tab-extras'
import { isValidAddressBarUrl, normalizeAddressBarInput } from '@shared/navigation/omnibox/url'
import { withInitialChatComposerFocus } from '@shared/chat/chat-url'
import { isChatComposerSurfaceUrl } from '@shared/tabs/chat-composer-surface'
import type { NewtabSeedResolver } from './split-url-policy'
import { workspaceTabExtras, type WorkspaceTabDescriptor } from '@shared/tabs/workspace-tab-descriptor'
import { requestedWorkspace } from './window-workspace-attachment'
import { jsonValueSignature } from '@shared/state/json-value-signature'
import { parseTerminalPopoutPageUrl, parseProjectGitDiffPageUrl } from '@shared/internal-pages/urls'
import type { BrowserWindowModel } from '@inspector/browser-runtime'

export type CreatedTabFocus = 'address' | 'chat-composer' | 'page' | 'preserve'
export interface WindowTabCreationPort {
  window: NativeSessionWindow
  policy: WindowSessionPolicy
  authorize(): () => boolean
  profileId(): string
  seed: NewtabSeedResolver
  promoteWarm?(url: string): number | null
  workspace?(request: WorkspaceTabDescriptor): Promise<WorkspaceTabDescriptor>
  focus(tabId: number, mode: CreatedTabFocus): Promise<void>
  report?(error: unknown): void
}

/** User tab creation is application policy over a single native operation.
 * Profiles, surface identity and focus do not come from a renderer manager. */
export class WindowTabCreationService {
  private disposed = false
  constructor(private readonly port: WindowTabCreationPort) {}
  dispose(): void { this.disposed = true }

  async execute(command: string, argument: unknown) {
    if (command !== 'open' || !argument || typeof argument !== 'object' || Array.isArray(argument)) throw Error('Invalid tab creation command')
    const value = argument as Record<string, unknown>
    if (Object.keys(value).some(key => !['url', 'active', 'afterTabId', 'focus', 'expectedRevision', 'workspace', 'tabExtras', 'newGroup'].includes(key))
      || value.newGroup !== undefined && (value.newGroup !== true || value.url !== FOCUSED_NEWTAB_URL
        || value.focus !== 'chat-composer' || value.active === false || value.afterTabId !== undefined
        || value.workspace !== undefined || value.tabExtras !== undefined)
      || value.url !== undefined && (typeof value.url !== 'string' || value.url.length > 2 ** 20)
      || value.active !== undefined && typeof value.active !== 'boolean'
      || value.afterTabId !== undefined && (!Number.isSafeInteger(value.afterTabId) || Number(value.afterTabId) <= 0)
      || value.focus !== undefined && (typeof value.focus !== 'string' || !['address', 'chat-composer', 'page', 'preserve'].includes(value.focus))) {
      throw Error('Invalid tab creation command')
    }
    const authorized = this.port.authorize(), profile = this.port.profileId()
    const current = () => !this.disposed && !this.port.window.isDestroyed() && authorized() && this.port.profileId() === profile
    if (!current()) throw Error('Tab creation is not authorized')
    const raw = (value.url as string | undefined)?.trim() ?? ''
    const url = raw ? normalizeAddressBarInput(raw, isValidAddressBarUrl) : this.port.policy.newTabOptions().url
    if (typeof url !== 'string' || !url) throw Error('Invalid tab creation URL')
    const destinationPath = parseTerminalPopoutPageUrl(url)?.projectPath ?? parseProjectGitDiffPageUrl(url)?.projectPath
    let before: BrowserWindowModel | undefined
    const readBefore = () => before ??= this.port.window.getBrowserTabModelSnapshot()
    if (value.expectedRevision !== undefined && (!Number.isSafeInteger(value.expectedRevision) || value.expectedRevision !== readBefore().revision)) {
      throw Error('The tab creation command is stale')
    }
    if (value.afterTabId !== undefined && !readBefore().ids.includes(value.afterTabId as number)) throw Error('The tab creation anchor is no longer owned')
    const anchorSignature = value.afterTabId === undefined ? undefined
      : jsonValueSignature(readBefore().states.find(tab => tab.id === value.afterTabId))
    const request = value.workspace !== undefined ? requestedWorkspace(value.workspace)
      : destinationPath ? requestedWorkspace({ rootPath: destinationPath, label: '' }) : undefined
    if (destinationPath && request?.rootPath !== destinationPath) throw Error('The creation destination workspace changed')
    const resolveWorkspace = this.port.workspace
    if (request && !resolveWorkspace) throw Error('Workspace creation is unavailable')
    const workspace = request && resolveWorkspace ? await resolveWorkspace(request) : undefined
    if (!current()) throw Error('Tab creation is no longer authorized')
    // Only workspace resolution yields before this point. Revalidate requested
    // fences against a fresh native read after it; ordinary unanchored creation
    // never needs to serialize or walk the window's unrelated tabs at all.
    let after: BrowserWindowModel | undefined
    const model = request ? () => after ??= this.port.window.getBrowserTabModelSnapshot() : readBefore
    if (value.expectedRevision !== undefined && (!Number.isSafeInteger(value.expectedRevision) || value.expectedRevision !== model().revision)) {
      throw Error('The tab creation command is stale')
    }
    if (value.afterTabId !== undefined && !model().ids.includes(value.afterTabId as number)) throw Error('The tab creation anchor is no longer owned')
    if (request && value.afterTabId !== undefined && anchorSignature
      !== jsonValueSignature(model().states.find(tab => tab.id === value.afterTabId))) throw Error('The original creation anchor changed')
    if (workspace && (workspace.rootPath !== request?.rootPath || workspace.worktreeStatus === 'deleting')) throw Error('The requested workspace is no longer available')
    const placement = value.afterTabId === undefined ? undefined : { afterTabId: value.afterTabId as number }
    const mode = (value.focus as CreatedTabFocus | undefined) ?? (!raw ? 'address' : isChatComposerSurfaceUrl(url) ? 'chat-composer' : 'page')
    const prepared = prepareWindowCreationUrl(model, placement, url, value.tabExtras, profile, this.port.seed,
      workspace ? workspaceTabExtras(workspace) : undefined)
    if (prepared.transferUrl) throw Error('Terminal transfers require the scoped terminal creation command')
    const destination = mode === 'chat-composer' ? withInitialChatComposerFocus(prepared.url) : prepared.url
    const options = this.port.policy.newTabOptions(destination, placement, placement ? model() : undefined)
    const groupId = value.newGroup ? `group-${randomUUID()}` : undefined
    const metadata = browserShellMetadataWithTabExtras(options.metadata, browserShellTabExtrasFromMetadata(prepared.metadata), false, groupId)
    if (!current()) throw Error('Tab creation is no longer authorized')
    let receipt: { tabId: number }
    if (groupId) {
      // Create both together so the current tab (including any split) stays untouched.
      const name = `Group ${model().groups.length + 1}`
      const group = { id: groupId, name, createdAt: Date.now(), kind: 'user', pinned: false }
      const created = this.port.window.createPlacedBrowserTab?.({
        ...options, metadata, url: destination, active: true, highlighted: true, pinned: false,
        expectedRevision: model().revision,
        placement: { newGroup: { title: name, collapsed: false, index: model().ids.length,
          metadata: { radius: { group } }, peerMetadata: [] } },
      })
      if (!created || !Number.isSafeInteger(created.webContentsHandleId) || created.webContentsHandleId <= 0) {
        throw Error('Native group creation was rejected')
      }
      receipt = { tabId: created.webContentsHandleId }
    } else {
      const driver = electronWindowDriver(this.port.window, { ...this.port.policy, newTabOptions: () => ({ ...options, metadata }) })
      const warmId = value.active !== false && !placement && !workspace && value.tabExtras === undefined
        ? this.port.promoteWarm?.(url) : null
      receipt = warmId ? { tabId: warmId } : await driver.execute({ type: 'open', active: value.active !== false,
        ...(placement ? { placement, expectedRevision: model().revision } : {}) }) as { tabId: number }
    }
    if (value.active !== false && current() && this.port.window.getBrowserTab(receipt.tabId)?.focused === true) {
      try { await this.port.focus(receipt.tabId, mode) }
      catch (error) {
        this.port.report?.(error)
        return { ...receipt, focusWarning: String(error) }
      }
    }
    return receipt
  }
}
