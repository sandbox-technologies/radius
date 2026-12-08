import type {
  BrowserShellRecentlyClosedEntry, BrowserShellRecentlyClosedEntryRemoveRequest,
  BrowserShellRecentlyClosedTabEntry, BrowserShellRecentlyClosedTabGroupEntry,
  BrowserShellRecentlyClosedTabsListRequest, BrowserShellRecentlyClosedTabsSnapshot,
  BrowserShellRecentlyClosedWindowEntry,
} from '@shared/tabs/recently-closed'
import type { ProfileWindowWriteRequest, ProfileWindowWriteReceipt } from './profile-session-storage'

export type UndoLedgerRecord =
  | { type: 'tab'; entry: BrowserShellRecentlyClosedTabEntry }
  | { type: 'tabGroup'; entry: BrowserShellRecentlyClosedTabGroupEntry }
  | { type: 'window'; entry: BrowserShellRecentlyClosedWindowEntry }

/** Paths are resolved from native persistent Sessions on main, never from IPC. */
export interface UndoLedgerStorage {
  prepareWindow(request: ProfileWindowWriteRequest): Promise<ProfileWindowWriteReceipt>
  discardWindow(token: string): Promise<void>
  list(storagePath: string, options?: BrowserShellRecentlyClosedTabsListRequest): Promise<BrowserShellRecentlyClosedTabsSnapshot>
  lookup(storagePath: string, target?: BrowserShellRecentlyClosedEntryRemoveRequest): Promise<BrowserShellRecentlyClosedEntry | null>
  record(storagePath: string, entries: UndoLedgerRecord[]): Promise<void>
  remove(storagePath: string, target: BrowserShellRecentlyClosedEntryRemoveRequest): Promise<BrowserShellRecentlyClosedTabsSnapshot>
  clear(storagePath: string): Promise<BrowserShellRecentlyClosedTabsSnapshot>
}

export const UNDO_LEDGER_METHODS = ['list', 'lookup', 'record', 'remove', 'clear', 'prepareWindow', 'discardWindow'] as const
export type UndoLedgerRequest = { id: number; method: keyof UndoLedgerStorage | 'close'; args: unknown[] }
export type UndoLedgerReply = { id: number; ok: true; value: unknown } | { id: number; ok: false; error: string }
