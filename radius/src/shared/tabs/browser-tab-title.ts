import { isChatPageUrl, parseChatPageUrl, parseSubagentPageUrl } from '../chat/chat-url.ts'
import type { BrowserTabDisplayTitleSource } from './browser-tab-display-types'

export const DEFAULT_TAB_CHROME_TITLE = 'New Tab'
export const DEFAULT_CHAT_CHROME_TITLE = 'New Chat'
export const CHAT_NOT_FOUND_CHROME_TITLE = 'Chat not found'
export const DEFAULT_BROWSER_SHELL_WINDOW_TITLE = 'Radius'

export type BrowserTabChromeTitleLike = {
  displayTitle?: string | null
  displayTitleSource?: BrowserTabDisplayTitleSource | null
  title?: string | null
  url?: string | null
}

export type BrowserTabChromeDiffTitleLike = BrowserTabChromeTitleLike & {
  diffStats?: {
    additions: number
    deletions: number
  } | null
}

export function getBrowserTabChromeDiffStats(
  tab: BrowserTabChromeDiffTitleLike | null | undefined,
): BrowserTabChromeDiffTitleLike['diffStats'] | undefined {
  if (tab?.displayTitleSource !== 'diff') return undefined
  return tab.diffStats ?? undefined
}

export function normalizeChatChromeTitle(label: string | null | undefined): string {
  const trimmed = label?.trim()
  if (!trimmed) return DEFAULT_CHAT_CHROME_TITLE
  return trimmed.toLowerCase() === 'new chat' ? DEFAULT_CHAT_CHROME_TITLE : trimmed
}

// Chat boot removes presentation parameters from the active document. The
// saved native surface and renderer can therefore spell the same route differently.
export function sameChatRoute(url: string | undefined, other: string | undefined) {
  const id = parseChatPageUrl(url)
  return !!id && id === parseChatPageUrl(other)
    && parseSubagentPageUrl(url)?.threadId === parseSubagentPageUrl(other)?.threadId
}

export function conversationTitle(value?: string | null) {
  const title = value?.trim()
  return title && title !== DEFAULT_CHAT_CHROME_TITLE && title !== CHAT_NOT_FOUND_CHROME_TITLE
    && !isChatPageUrl(title) ? title : null
}

function getWebDestinationTitle(rawUrl: string | null | undefined): string | null {
  if (!rawUrl?.trim()) return null
  try {
    const url = new URL(rawUrl)
    // Internal surfaces keep their semantic labels, never their implementation URLs.
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    const host = url.host.replace(/^www\./, '')
    const path = url.pathname === '/' && !url.search && !url.hash ? '' : url.pathname
    // Build from URL components so embedded usernames/passwords are not displayed.
    return `${host}${path}${url.search}${url.hash}`
  } catch {
    return null
  }
}

export function getBrowserTabChromeTitle(
  tab: BrowserTabChromeTitleLike | null | undefined,
  fallback = DEFAULT_TAB_CHROME_TITLE,
): string {
  const displayTitle = tab?.displayTitle?.trim()
  if (displayTitle) return displayTitle
  const title = tab?.title?.trim()
  return title || getWebDestinationTitle(tab?.url) || fallback
}

export function getBrowserShellWindowTitle(
  activeTab: BrowserTabChromeTitleLike | null | undefined,
): string {
  if (!activeTab) return DEFAULT_BROWSER_SHELL_WINDOW_TITLE
  return getBrowserTabChromeTitle(activeTab)
}

export function shouldAnimateBrowserTabChromeTitle(tab: BrowserTabChromeTitleLike | null | undefined): boolean {
  return tab?.displayTitleSource === 'chat'
}

export function getBrowserTabChromeTitleAnimationIdentity(
  tab: BrowserTabChromeTitleLike | null | undefined,
): string | null {
  if (tab?.displayTitleSource !== 'chat') return null
  const chatId = parseChatPageUrl(tab.url)
  return chatId
}
