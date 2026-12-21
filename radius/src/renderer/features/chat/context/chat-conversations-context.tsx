import * as React from 'react'

import {
  getBrowserShellConversationScopeId,
  getBrowserShellConversationScopeKind,
} from '@shared/chat/conversation-scope'
import { useBrowserShellChatHost } from '../host/browser-shell-chat-host'

export { getBrowserShellConversationScopeId, getBrowserShellConversationScopeKind }
export type {
  ActiveConversationIdentity,
  BrowserShellChatConversation,
  BrowserShellChatTabExtras,
  EnsureConversationRequest,
} from './chat-conversations-state'

export function ChatConversationsProvider({ children }: { children: React.ReactNode }) {
  return <>{children}</>
}

export function useChatConversations() {
  const host = useBrowserShellChatHost()
  return {
    projectsById: host.projectsById,
    conversationsByScopeId: host.conversationsByScopeId,
    conversationHistoryByScopeId: host.conversationHistoryByScopeId,
    activeConversationIdByBrowserTabId: host.activeConversationIdByBrowserTabId,
    tabExtrasById: host.tabExtrasById,
    activeBrowserTabId: host.activeBrowserTabId,
    activeConversation: host.activeConversation,
    setActiveBrowserTabContext: host.setActiveBrowserTabContext,
    ensureConversationForTab: host.ensureConversationForTab,
    setActiveBrowserTab: host.setActiveBrowserTabContext,
    getConversationsForScope: host.getConversationsForScope,
    getConversationHistoryForScope: host.getConversationHistoryForScope,
    getConversationByIdInScope: host.getConversationByIdInScope,
    createConversation: host.createConversation,
    createConversationInScope: host.createConversationInScope,
    createConversationWithId: host.createConversationWithId,
    findConversationForTab: host.findConversationForTab,
    getSelectedConversationForTab: host.getSelectedConversationForTab,
    selectConversationForTab: host.selectConversationForTab,
    openConversationForSurface: host.openConversationForSurface,
    clearPendingSeedForBrowserTab: host.clearPendingSeedForBrowserTab,
    setPendingSeedForBrowserTab: host.setPendingSeedForBrowserTab,
    setActiveConversation: host.setActiveConversation,
    removeBrowserTab: host.removeBrowserTab,
    removeConversation: host.removeConversation,
    openConversationFromHistory: host.openConversationFromHistory,
    removeConversationFromHistory: host.removeConversationFromHistory,
    updateConversationLabel: host.updateConversationLabel,
    updateConversationInputState: host.updateConversationInputState,
    getConversationInputState: host.getConversationInputState,
    reorderConversationsForScope: host.reorderConversationsForScope,
    clearAllChatTabs: host.clearAllChatTabs,
    updateBrowserTabExtras: host.updateBrowserTabExtras,
    getBrowserTabExtras: host.getBrowserTabExtras,
    getBrowserTabChatTransfer: host.getBrowserTabChatTransfer,
    adoptBrowserTabChatTransfer: host.adoptBrowserTabChatTransfer,
    migrateActiveConversationToScope: host.migrateActiveConversationToScope,
    migrateEphemeralConversationToProjectScope: host.migrateEphemeralConversationToProjectScope,
    attachProjectToBrowserTab: host.attachProjectToBrowserTab,
    detachProjectFromBrowserTab: host.detachProjectFromBrowserTab,
    getScopeIdForTab: host.getScopeIdForTab,
    getScopeKindForTab: host.getScopeKindForTab,
  }
}
