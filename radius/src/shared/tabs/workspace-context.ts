import { browserShellTabExtrasFromMetadata } from './tab-extras'
import { chatRestoreMetadataFromNativeMetadata } from './chat-restore-metadata'
import { jsonValueSignature } from '@shared/state/json-value-signature'

export function workspaceContextIdentity(metadata: unknown): string {
  return jsonValueSignature({ extras: browserShellTabExtrasFromMetadata(metadata) ?? null,
    chat: chatRestoreMetadataFromNativeMetadata(metadata) ?? null })
}
