import type { BrowserTabChromeTitleLike } from '@shared/tabs/browser-tab-title'

/** Read-only native model projection; never a second owner of browser state. */
export interface OmniboxTabObservation extends BrowserTabChromeTitleLike {
  tabId: number
  browserTabId: number
  url: string
  favicons: readonly string[]
}
