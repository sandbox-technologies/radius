import * as React from 'react'

import { parseChatPageUrl } from '@shared/chat/chat-url'
import {
  deriveChatAddressBarDisplayMetadata,
  type ChatAddressBarDisplayMetadata,
} from '@renderer/features/tabs/lib/chat-tab-display-title'

import { useChatHostChromeState } from '../browser-shell-chat-host'
import { conversationHasMessageActivity } from '../browser-shell-chat-host-selectors'
import { rendererProfilesStore } from '@renderer/features/profiles/state/renderer-profiles-store'
import { browserShellTabExtrasStore } from '@renderer/features/tabs/state/tab-extras-store'

export type ChatChromeState = {
  addressBarDisplay: ChatAddressBarDisplayMetadata | null
  hasMessageActivity: boolean
}

export function useChatChromeState({
  browserTabId,
  cellUrl,
}: {
  browserTabId?: number | null
  cellUrl: string
}): ChatChromeState {
  const chatHostState = useChatHostChromeState()
  const {
    activeConversationIdByBrowserTabId,
    conversationRecoveryByTabId,
    conversationsByScopeId,
    conversationHistoryByScopeId,
    projectsById,
  } = chatHostState
  const currentProfileId = React.useSyncExternalStore(
    rendererProfilesStore.subscribe,
    () => rendererProfilesStore.getSnapshot().currentProfile?.id ?? null,
    () => rendererProfilesStore.getSnapshot().currentProfile?.id ?? null,
  )
  const tabExtras = React.useSyncExternalStore(
    browserShellTabExtrasStore.subscribe,
    () => browserTabId === null || browserTabId === undefined
      ? undefined
      : browserShellTabExtrasStore.getExtras(browserTabId),
    () => browserTabId === null || browserTabId === undefined
      ? undefined
      : browserShellTabExtrasStore.getExtras(browserTabId),
  )
  const tabExtrasById = React.useMemo(
    () => browserTabId === null || browserTabId === undefined || !tabExtras
      ? {}
      : { [browserTabId]: tabExtras },
    [browserTabId, tabExtras],
  )

  const addressBarDisplay = React.useMemo(
    () =>
      deriveChatAddressBarDisplayMetadata(
        cellUrl,
        {
          browserTabId: browserTabId ?? null,
          conversationRecoveryByTabId,
          conversationsByScopeId,
          conversationHistoryByScopeId,
          profileId: tabExtras?.profileId ?? currentProfileId,
          projectsById,
          tabExtrasById,
        },
        browserTabId ?? null,
      ),
    [
      browserTabId,
      cellUrl,
      conversationHistoryByScopeId,
      conversationRecoveryByTabId,
      conversationsByScopeId,
      currentProfileId,
      projectsById,
      tabExtras?.profileId,
      tabExtrasById,
    ],
  )
  const routedConversationId = React.useMemo(() => parseChatPageUrl(cellUrl), [cellUrl])
  const fallbackConversationId =
    browserTabId === null || browserTabId === undefined
      ? null
      : activeConversationIdByBrowserTabId[browserTabId] ?? null
  const surfaceConversationId = routedConversationId ?? fallbackConversationId
  const hasMessageActivity = conversationHasMessageActivity(chatHostState, surfaceConversationId)

  return React.useMemo(
    () => ({
      addressBarDisplay,
      hasMessageActivity,
    }),
    [addressBarDisplay, hasMessageActivity],
  )
}
