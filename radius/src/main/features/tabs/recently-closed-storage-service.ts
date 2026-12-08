import { randomUUID } from 'node:crypto'
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import {
  findBrowserShellRecentlyClosedEntry, newestBrowserShellRecentlyClosedEntry,
  normalizeBrowserShellRecentlyClosedTabEntry, normalizeBrowserShellRecentlyClosedTabGroupEntry,
  normalizeBrowserShellRecentlyClosedTabsSnapshot, normalizeBrowserShellRecentlyClosedWindowEntry,
  type BrowserShellRecentlyClosedEntryRemoveRequest,
  type BrowserShellRecentlyClosedTabsListRequest, type BrowserShellRecentlyClosedTabsSnapshot,
} from '@shared/tabs/recently-closed'
import type { UndoLedgerRecord } from './recently-closed-storage-contracts'
import { undoLedgerPresentation } from './recently-closed-storage-presentation'

const empty = (): BrowserShellRecentlyClosedTabsSnapshot => ({ version: 1, tabs: [], tabGroups: [], windows: [] })

function pathFor(storagePath: string): string {
  if (typeof storagePath !== 'string' || !isAbsolute(storagePath)) throw Error('A native persistent Session storage path is required')
  // Preserve the existing Electron profile ledger and schema, not a second
  // source of restore state. All Radius writers use this one worker.
  return join(storagePath, 'browser-shell', 'recently-closed-tabs.json')
}

function normalize(value: unknown): BrowserShellRecentlyClosedTabsSnapshot {
  const snapshot = normalizeBrowserShellRecentlyClosedTabsSnapshot(value)
  if (!snapshot) throw Error('Invalid recently-closed ledger; existing data was not overwritten')
  // Match the existing native ledger's per-group retention bound as well as
  // its 100 tab / 50 group / 50 window top-level limits.
  snapshot.tabGroups = snapshot.tabGroups.map(group => ({ ...group, tabs: group.tabs.slice(0, 100) }))
  return snapshot
}

function read(filePath: string): BrowserShellRecentlyClosedTabsSnapshot {
  let text: string
  try { text = readFileSync(filePath, 'utf8') }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return empty()
    throw error
  }
  // Corrupt/unreadable data must not masquerade as an empty store followed by
  // a destructive overwrite. Explicit Clear remains available to the user.
  return normalize(JSON.parse(text))
}

function write(filePath: string, value: BrowserShellRecentlyClosedTabsSnapshot): void {
  const bytes = JSON.stringify(normalize(value)) + '\n'
  const directory = dirname(filePath), temporary = `${filePath}.${process.pid}.${randomUUID()}.tmp`
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  let fd: number | undefined
  let temporaryRemoved = false
  try {
    fd = openSync(temporary, 'wx', 0o600)
    writeFileSync(fd, bytes, 'utf8')
    fsyncSync(fd)
    closeSync(fd); fd = undefined
    renameSync(temporary, filePath)
    temporaryRemoved = true
    if (readFileSync(filePath, 'utf8') !== bytes) throw Error('Recently-closed write readback failed; commit is uncertain')
  } finally {
    if (fd !== undefined) closeSync(fd)
    if (!temporaryRemoved) {
      // Keep the primary write error. A failed cleanup must not hide whether
      // the commit was accepted; never retry the mutation here.
      try { unlinkSync(temporary) }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error('Undo temporary-file cleanup failed', error) }
    }
  }
}

function validateTarget(target: BrowserShellRecentlyClosedEntryRemoveRequest): void {
  if (!target || typeof target.id !== 'string' || !target.id.trim()
    || target.type !== undefined && !['tab', 'tabGroup', 'window'].includes(target.type)) throw Error('Invalid recently-closed target')
}

/** Synchronous implementation runs only in the storage worker, never on main. */
export function createUndoLedgerStorage() {
  return {
    list(storagePath: string, options: BrowserShellRecentlyClosedTabsListRequest = {}): BrowserShellRecentlyClosedTabsSnapshot {
      const snapshot = read(pathFor(storagePath))
      const limited = normalizeBrowserShellRecentlyClosedTabsSnapshot(snapshot,
        { ...options, ...(typeof options.maxEntries === 'number' ? { maxTabs: options.maxEntries } : {}) })
      if (!limited) throw Error('Invalid recently-closed list')
      return undoLedgerPresentation(limited)
    },
    lookup(storagePath: string, target?: BrowserShellRecentlyClosedEntryRemoveRequest) {
      if (target) validateTarget(target)
      const snapshot = read(pathFor(storagePath))
      return target ? findBrowserShellRecentlyClosedEntry(snapshot, target) : newestBrowserShellRecentlyClosedEntry(snapshot)
    },
    record(storagePath: string, records: UndoLedgerRecord[]): void {
      if (!Array.isArray(records) || records.length > 1000) throw Error('Invalid undo record batch')
      const seen = new Set<string>()
      const entries = records.map(record => {
        const entry = record?.type === 'tab' ? normalizeBrowserShellRecentlyClosedTabEntry(record.entry)
          : record?.type === 'tabGroup' ? normalizeBrowserShellRecentlyClosedTabGroupEntry(record.entry)
          : record?.type === 'window' ? normalizeBrowserShellRecentlyClosedWindowEntry(record.entry) : null
        const key = JSON.stringify([record?.type, entry?.id])
        if (!entry || seen.has(key)) throw Error('Invalid or duplicate undo record; batch was not written')
        seen.add(key)
        return { type: record.type, entry } as UndoLedgerRecord
      })
      if (!entries.length) return
      const filePath = pathFor(storagePath), current = read(filePath)
      // The last accepted close wins timestamp ties, matching sequential native
      // record calls. Validate everything before one atomic read/modify/write.
      const tabs = entries.flatMap(record => record.type === 'tab' ? [record.entry] : []).reverse()
      const groups = entries.flatMap(record => record.type === 'tabGroup' ? [record.entry] : []).reverse()
      const windows = entries.flatMap(record => record.type === 'window' ? [record.entry] : []).reverse()
      write(filePath, { version: 1,
        tabs: [...tabs, ...current.tabs.filter(entry => !seen.has(JSON.stringify(['tab', entry.id])))],
        tabGroups: [...groups, ...current.tabGroups.filter(entry => !seen.has(JSON.stringify(['tabGroup', entry.id])))],
        windows: [...windows, ...current.windows.filter(entry => !seen.has(JSON.stringify(['window', entry.id])))],
      })
    },
    remove(storagePath: string, target: BrowserShellRecentlyClosedEntryRemoveRequest): BrowserShellRecentlyClosedTabsSnapshot {
      validateTarget(target)
      const filePath = pathFor(storagePath), snapshot = read(filePath)
      if (!findBrowserShellRecentlyClosedEntry(snapshot, target)) return undoLedgerPresentation(snapshot)
      const retained = { ...snapshot,
        tabs: target.type && target.type !== 'tab' ? snapshot.tabs : snapshot.tabs.filter(entry => entry.id !== target.id),
        tabGroups: target.type && target.type !== 'tabGroup' ? snapshot.tabGroups : snapshot.tabGroups.filter(entry => entry.id !== target.id),
        windows: target.type && target.type !== 'window' ? snapshot.windows : snapshot.windows.filter(entry => entry.id !== target.id),
      }
      write(filePath, retained)
      return undoLedgerPresentation(retained)
    },
    clear(storagePath: string): BrowserShellRecentlyClosedTabsSnapshot {
      const filePath = pathFor(storagePath)
      // An explicit clear also recovers a corrupt file. Never require a read
      // of the bad payload before honoring the user's deletion request.
      write(filePath, empty())
      return empty()
    },
  }
}
