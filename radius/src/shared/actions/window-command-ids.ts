import type { BrowserShortcutId } from '@shared/shortcuts/contracts'
import type { BrowserTabSelection } from '@inspector/browser-runtime'

/** Intent only: native Chromium traversal chooses the live slot/pane. */
export function windowSelectionForShortcut(id: BrowserShortcutId): BrowserTabSelection | null {
  if (id === 'tabs.next' || id === 'tabs.previous') return { kind: id === 'tabs.next' ? 'next' : 'previous' }
  const match = /^tabs\.select-([1-9])$/.exec(id)
  return match ? match[1] === '9' ? { kind: 'last' } : { kind: 'index', index: Number(match[1]) - 1 } : null
}

/** Cheap boot-time description. Implementations load with the window capability. */
export const MAIN_WINDOW_ACTION_IDS: readonly BrowserShortcutId[] = [
  'tabs.new', 'tabs.close', 'tabs.reopen-closed', 'tabs.reload', 'nav.back', 'nav.forward', 'nav.stop',
  'address-bar.focus', 'tabs.search', 'tabs.new-in-active-group', 'tabs.split-left', 'tabs.split-right', 'tabs.split-down',
  'chat.new', 'terminal.new', 'help.contact',
  'tabs.next', 'tabs.previous', 'tabs.select-1', 'tabs.select-2', 'tabs.select-3',
  'tabs.select-4', 'tabs.select-5', 'tabs.select-6', 'tabs.select-7', 'tabs.select-8', 'tabs.select-9',
]
