import { isNewtabUrl } from '@shared/internal-pages/urls'
import { parseChatPageUrl } from '@shared/chat/chat-url'

/** Radius presentation policy after native selection, never a second activation. */
export function restoreNativeComposerFocus(page: {
  getURL(): string
  isDestroyed(): boolean
  executeJavaScript(script: string): Promise<unknown>
}, isSelected: () => boolean, restore = false): void {
  if (page.isDestroyed() || !isSelected()) return
  const url = page.getURL()
  if (!isNewtabUrl(url) && !parseChatPageUrl(url)) return
  // The target may navigate or lose selection while this reaches its renderer.
  // Neither a late response nor a detached chat may steal the new target's input.
  const script = `(() => {
    if (location.href !== ${JSON.stringify(url)} || !document.hasFocus()) return false;
    const dispatch = window.__dispatchContentViewPageMessage;
    if (typeof dispatch !== 'function') return false;
    return Boolean(dispatch('newtab:focus-input', { restore: ${restore} }));
  })()`
  void page.executeJavaScript(script).catch(() => { /* navigation/close revokes delivery */ })
}
