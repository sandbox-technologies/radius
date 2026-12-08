import { parseChatPageUrl } from '@shared/chat/chat-url'
import { isNewtabUrl } from '@shared/internal-pages/urls'

export function isChatComposerSurfaceUrl(rawUrl: string | undefined | null): boolean {
  return isNewtabUrl(rawUrl) ||
    parseChatPageUrl(rawUrl) !== null
}
