import type { BrowserWindowModel } from '@inspector/browser-runtime'
import { nativeProductGroups } from './tab-creation-policy'
import { isProjectFolderTabGroup } from '@shared/tabs/tab-group-observation'
import { browserShellMetadataWithTabExtras, browserShellTabExtrasFromMetadata } from '@shared/tabs/tab-extras'
import { chatRestoreMetadataFromNativeMetadata, tabMetadataWithChatRestore } from '@shared/tabs/chat-restore-metadata'
import { getBrowserShellConversationScopeId } from '@shared/chat/conversation-scope'
import { scratchPersistenceRootForConversation } from '@shared/chat/scratch-persistence-root'
import { jsonValueSignature } from '@shared/state/json-value-signature'
import { workspaceContextIdentity } from '@shared/tabs/workspace-context'
import { orderTabIdsWithPinnedGroups } from '@shared/tabs/tab-group-policy'

export interface WindowWorkspaceDetachmentPort {
  read(): BrowserWindowModel
  authorize(): () => boolean
  profileId(): string
  excludedTabIds(): ReadonlySet<number>
  transaction(plan: { expectedRevision: number; operations: Record<string, unknown>[] }): {
    success: boolean; error: string; revision: number; layoutRevision: number
  }
}

/** Radius policy over a single native commit. Detaching workspace context
 * never tears a split apart or optimistically changes a UI projection. */
export class WindowWorkspaceDetachmentService {
  private disposed = false
  constructor(private readonly port: WindowWorkspaceDetachmentPort) {}
  dispose(): void { this.disposed = true }
  execute(command: string, argument: unknown) {
    if (command !== 'detach' || !argument || typeof argument !== 'object' || Array.isArray(argument)) throw Error('Invalid workspace detachment')
    const value = argument as Record<string, unknown>
    if (Object.keys(value).some(key => !['tabId', 'conversationId', 'profileId', 'expectedContext', 'expectedRevision'].includes(key))
      || !Number.isSafeInteger(value.tabId) || Number(value.tabId) <= 0
      || ['conversationId', 'profileId'].some(key => value[key] !== undefined
        && (typeof value[key] !== 'string' || !String(value[key]).trim() || String(value[key]).length > 1024))
      || value.expectedContext !== undefined && (typeof value.expectedContext !== 'string' || value.expectedContext.length > 65536)) {
      throw Error('Invalid workspace detachment')
    }
    const authorized = this.port.authorize(), profile = this.port.profileId()
    if (this.disposed || !profile || !authorized()) throw Error('Workspace detachment is not authorized')
    const model = this.port.read(), tab = model.states.find(tab => tab.id === value.tabId)
    if (!tab || !model.ids.includes(tab.id)) throw Error('The workspace tab is no longer owned')
    if (value.expectedRevision !== undefined && (!Number.isSafeInteger(value.expectedRevision) || value.expectedRevision !== model.revision)
      || value.expectedContext !== undefined && value.expectedContext !== workspaceContextIdentity(tab.metadata)) throw Error('The workspace detachment is stale')
    const extras = browserShellTabExtrasFromMetadata(tab.metadata), chat = chatRestoreMetadataFromNativeMetadata(tab.metadata)
    if (value.profileId && value.profileId !== profile || extras?.profileId && extras.profileId !== profile
      || chat?.profileId && chat.profileId !== profile) throw Error('Workspace context belongs to another profile')
    if (value.conversationId && chat && value.conversationId !== chat.conversationId) throw Error('The active conversation changed')
    const conversationId = chat?.conversationId ?? value.conversationId as string | undefined
    const groups = nativeProductGroups(model), group = groups.find(group => group.tabIds.includes(tab.id))
    const leaves = (node: BrowserWindowModel['layout']['slots'][number]['root']): number[] =>
      node.kind === 'leaf' ? [node.tabId] : node.children.flatMap(leaves)
    const ids = model.layout.slots.map(slot => leaves(slot.root)).find(ids => ids.includes(tab.id)) ?? [tab.id]
    const excluded = this.port.excludedTabIds()
    if (ids.some(id => excluded.has(id)) || group?.kind === 'agent' || group?.managed && !isProjectFolderTabGroup(group)) throw Error('The workspace collection is protected')
    const ungroup = group && isProjectFolderTabGroup(group)
    const nextExtras = { ...extras, profileId: profile }
    for (const key of ['projectPath', 'projectLabel', 'workspaceKind', 'workspaceId', 'sourceProjectPath', 'worktreeStatus', 'worktreeError', 'worktreeRetrying'] as const) delete nextExtras[key]
    if (conversationId) nextExtras.persistenceRootPath = scratchPersistenceRootForConversation(conversationId, {
      profileId: profile, browsingSessionId: extras?.browsingSessionId ?? chat?.browsingSessionId,
    })
    const nextChat = conversationId ? {
      conversationId, profileId: profile,
      scopeId: getBrowserShellConversationScopeId({ browserTabId: tab.id, profileId: profile }),
      ...(nextExtras.browsingSessionId ?? chat?.browsingSessionId
        ? { browsingSessionId: nextExtras.browsingSessionId ?? chat?.browsingSessionId } : {}),
      ...(nextExtras.persistenceRootPath ? { persistenceRootPath: nextExtras.persistenceRootPath } : {}),
    } : undefined
    const operations: Record<string, unknown>[] = []
    const affected = ungroup ? ids : [tab.id]
    for (const id of affected) {
      const peer = model.states.find(tab => tab.id === id)
      if (!peer) throw Error('The native split is incomplete')
      const pinnedGroup = !ungroup && group?.pinned ? group.id : undefined
      let metadata: unknown = browserShellMetadataWithTabExtras(peer.metadata,
        id === tab.id ? nextExtras : browserShellTabExtrasFromMetadata(peer.metadata), Boolean(peer.pinned), pinnedGroup)
      if (id === tab.id) metadata = tabMetadataWithChatRestore(metadata, nextChat)
      if (jsonValueSignature(metadata ?? {}) !== jsonValueSignature(peer.metadata ?? {})) operations.push({ type: 'setTabMetadata', wcId: id, metadata: metadata ?? {} })
    }
    if (ungroup) {
      operations.push({ type: 'ungroupTabs', wcIds: ids })
      if (group.pinned) {
        // Removing membership must also leave the Radius pinned-group section.
        // Commit placement with metadata and membership, never let an adapter
        // repair the strip by sorting its projection after the native commit.
        const detached = new Set(ids)
        const nextGroups = groups.map(item => ({ ...item,
          tabIds: item.tabIds.filter(id => !detached.has(id)),
        }))
        const order = orderTabIdsWithPinnedGroups(model.ids,
          model.states.filter(tab => tab.pinned).map(tab => tab.id), nextGroups)
        operations.push({ type: 'moveTabs', wcIds: ids,
          toIndex: order.findIndex(id => detached.has(id)) })
      }
    }
    if (this.disposed || !authorized() || this.port.profileId() !== profile) throw Error('Workspace detachment is no longer authorized')
    const result = operations.length ? this.port.transaction({ expectedRevision: model.revision, operations })
      : { success: true, error: '', revision: model.revision, layoutRevision: model.layoutRevision }
    if (!result.success) throw Error(result.error)
    if (!Number.isSafeInteger(result.revision) || result.revision < 0
      || !Number.isSafeInteger(result.layoutRevision) || result.layoutRevision < 0) throw Error('Workspace detachment returned no native receipt')
    return { tabId: tab.id, accepted: true, acceptedRevision: result.revision, acceptedLayoutRevision: result.layoutRevision,
      persistenceRootPath: nextExtras.persistenceRootPath ?? null, conversationId: conversationId ?? null,
      clearedEditingGroupId: ungroup && group.tabIds.every(id => ids.includes(id)) ? group.id : null }
  }
}
