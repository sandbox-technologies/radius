import { browserShellTabExtrasFromMetadata } from '@shared/tabs/tab-extras'
import { chatRestoreMetadataFromNativeMetadata } from '@shared/tabs/chat-restore-metadata'
import { jsonValueSignature } from '@shared/state/json-value-signature'
import { getMainWindowClient } from './window-session'

export function mainWindowTabContextArgument(tabId: number, base: unknown, desired: unknown) {
  const baseChat = chatRestoreMetadataFromNativeMetadata(base) ?? null
  const chat = chatRestoreMetadataFromNativeMetadata(desired) ?? null
  return { tabId, baseExtras: browserShellTabExtrasFromMetadata(base) ?? null,
    extras: browserShellTabExtrasFromMetadata(desired) ?? null,
    ...(jsonValueSignature(baseChat) === jsonValueSignature(chat) ? {} : { baseChat, chat }),
  }
}

/** Optional application adapter, not a dependency of window-session boot. Send
 * Radius fields and their observed base, never a replacement metadata object. */
export async function synchronizeMainWindowTabContext(tabId: number, base: unknown, desired: unknown): Promise<boolean> {
  const result = await getMainWindowClient().execute({ type: 'capability', capability: 'tab-metadata', command: 'sync-context',
    argument: mainWindowTabContextArgument(tabId, base, desired),
  }) as { tabId?: unknown; accepted?: unknown; reason?: unknown } | null
  if (result?.tabId !== tabId || result.accepted !== true && !(result.accepted === false && result.reason === 'context-changed')) {
    throw Error('Invalid main-owned context receipt')
  }
  return result.accepted === true
}
