// Firefox reader format attribution is in packages/profile-extractor/src/firefox-reader.ts.
import type { BrowserImportSurface, BrowserShellProfileImportStores, BrowserShellProfileRecord } from '@shared/profiles/contracts'
import {
  firefoxBookmarksForDestination,
  firefoxPasswordCapability,
  readFirefoxBookmarks,
  readFirefoxHistory,
  type FirefoxReaderOptions,
} from '@inspector/profile-extractor'
import type { ExtractedBookmarkNode } from '@inspector/profile-extractor'
import { importedBookmarkBatches } from './imported-bookmark-roots'

export type FirefoxNativeImportResult = {
  success?: boolean
  imported?: string[]
  counts?: Record<string, number>
  skipped?: Array<{ surface?: string; reason?: string; count?: number }>
  warnings?: string[]
}
export type FirefoxNativeImportSession = {
  importBookmarks?: (tree: ExtractedBookmarkNode[], options?: { parentId?: string }) => Promise<FirefoxNativeImportResult>
  importHistory?: (entries: Array<{ url: string; title?: string; visitTime?: number }>) => Promise<FirefoxNativeImportResult>
  flushProfileStores?: () => Promise<void>
}
export type FirefoxProfileImportResult = {
  imported: BrowserImportSurface[]
  counts: Partial<Record<BrowserImportSurface, number>>
  skipped: Partial<Record<BrowserImportSurface, number>>
  warnings: string[]
}
export type FirefoxProfileImportDependencies = FirefoxReaderOptions & {
  /** Tests use synthetic sessions; production resolves exactly profile.partition. */
  getSession?: (partition: string) => Promise<FirefoxNativeImportSession> | FirefoxNativeImportSession
}

const validCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const linkCount = (nodes: ExtractedBookmarkNode[]): number => nodes.reduce((sum, node) => sum + (node.type === 'bookmark' ? 1 : linkCount(node.children)), 0)

function acknowledge(result: FirefoxNativeImportResult, surface: 'bookmarks' | 'history', requested: number) {
  const warnings = [...(result.warnings ?? [])]
  const value = surface === 'bookmarks' ? result.counts?.bookmarkUrls ?? result.counts?.bookmarks : result.counts?.history
  // Never substitute the input count for an absent/zero native acknowledgement.
  const imported = validCount(value) ? Math.min(value, requested) : 0
  if (!validCount(value)) warnings.push(`Firefox ${surface}: native API did not report an actual imported count; result is unconfirmed.`)
  if (validCount(value) && value > requested) warnings.push(`Firefox ${surface}: native API reported an inconsistent count; count was bounded to submitted records.`)
  const skipped = (result.skipped ?? []).filter(item => !item.surface || item.surface === surface)
    .reduce((sum, item) => sum + (validCount(item.count) ? item.count : 0), 0)
  for (const item of result.skipped ?? []) {
    if ((!item.surface || item.surface === surface) && item.reason) warnings.push(`Firefox ${surface}: ${item.reason}`)
  }
  if (result.success === false) warnings.push(`Firefox ${surface}: native API reported a failure; acknowledged partial writes are retained in the count.`)
  if (imported < requested) {
    warnings.push(requested - imported === 1
      ? `Firefox ${surface}: 1 submitted record was not acknowledged as imported.`
      : `Firefox ${surface}: ${requested - imported} submitted records were not acknowledged as imported.`)
  }
  return { imported, skipped: Math.max(skipped, requested - imported), warnings }
}

/**
 * Imports ONLY opted-in bookmarks/history into the exact destination partition.
 * Tabs belong to parent's preflight snapshot; cookies belong to secret-import.
 * Passwords are reported unsupported independently, never blocking other data.
 */
export async function importFirefoxProfileToProfile(options: {
  sourceProfilePath: string
  profile: BrowserShellProfileRecord
  stores: BrowserShellProfileImportStores
}, dependencies: FirefoxProfileImportDependencies = {}): Promise<FirefoxProfileImportResult> {
  const output: FirefoxProfileImportResult = { imported: [], counts: {}, skipped: {}, warnings: [] }
  if (options.stores.passwords === true) {
    output.counts.passwords = 0
    output.warnings.push(...firefoxPasswordCapability().warnings.map(item => item.message))
  }
  if (options.stores.bookmarks !== true && options.stores.history !== true) return output
  let browserSession: FirefoxNativeImportSession
  let attemptedWrite = false
  try {
    if (!options.profile.partition) throw new Error('Missing destination partition')
    browserSession = dependencies.getSession
      ? await dependencies.getSession(options.profile.partition)
      : (await import('electron')).session.fromPartition(options.profile.partition) as FirefoxNativeImportSession
  } catch {
    output.warnings.push('Firefox import could not open the selected destination partition; no stores were written.')
    if (options.stores.bookmarks) output.counts.bookmarks = 0
    if (options.stores.history) output.counts.history = 0
    return output
  }
  if (options.stores.bookmarks === true) {
    const read = readFirefoxBookmarks(options.sourceProfilePath, dependencies)
    const converted = firefoxBookmarksForDestination(read.data)
    output.warnings.push(...read.warnings.map(item => item.message), ...converted.warnings.map(item => item.message))
    output.counts.bookmarks = 0
    output.skipped.bookmarks = read.skippedCount + converted.skippedCount
    if (read.status !== 'unavailable' && converted.data.length) {
      const requested = linkCount(converted.data)
      if (!browserSession.importBookmarks) {
        output.skipped.bookmarks += requested
        output.warnings.push('This Electron build does not expose session.importBookmarks(); Firefox bookmarks were not written.')
      } else {
        for (const batch of importedBookmarkBatches(converted.data)) {
          const batchRequested = linkCount(batch.nodes)
          try {
            // System roots route by role; user/special folders stay whole.
            // Neither names nor URLs are used for replacement or deduplication.
            attemptedWrite = true
            const ack = acknowledge(await browserSession.importBookmarks(batch.nodes, { parentId: batch.parentId }), 'bookmarks', batchRequested)
            output.counts.bookmarks += ack.imported
            output.skipped.bookmarks += ack.skipped
            output.warnings.push(...ack.warnings)
          } catch {
            output.skipped.bookmarks += batchRequested
            output.warnings.push(`Firefox bookmark write to root ${batch.parentId} failed; acknowledged batches remain counted and unacknowledged partial writes require review before retrying.`)
          }
        }
        if (output.counts.bookmarks > 0) output.imported.push('bookmarks')
      }
    }
  }
  if (options.stores.history === true) {
    const read = readFirefoxHistory(options.sourceProfilePath, dependencies)
    output.warnings.push(...read.warnings.map(item => item.message))
    output.counts.history = 0
    output.skipped.history = read.skippedCount
    const entries = read.data.flatMap(place => (place.visits ?? []).map(visit => ({ url: place.url, title: place.title, visitTime: visit.visitTime })))
      .sort((a, b) => (a.visitTime ?? 0) - (b.visitTime ?? 0))
    const withoutVisits = read.data.filter(place => !place.visits?.length).length
    if (withoutVisits) {
      output.skipped.history += withoutVisits
      output.warnings.push(`${withoutVisits} Firefox history places had no readable visits; no synthetic visit was created.`)
    }
    if (entries.length) {
      output.warnings.push('Firefox visit transition/referrer identities are retained by the reader but are not supported by this native history writer; URLs, titles, and visit times are submitted without URL deduplication.')
      if (!browserSession.importHistory) {
        output.skipped.history += entries.length
        output.warnings.push('This Electron build does not expose session.importHistory(); Firefox history was not written.')
      } else {
        for (let index = 0; index < entries.length; index += 250) {
          const chunk = entries.slice(index, index + 250)
          try {
            attemptedWrite = true
            const ack = acknowledge(await browserSession.importHistory(chunk), 'history', chunk.length)
            output.counts.history += ack.imported
            output.skipped.history += ack.skipped
            output.warnings.push(...ack.warnings)
          } catch {
            output.skipped.history += entries.length - index
            output.warnings.push('Firefox history write failed; earlier acknowledged chunks remain imported. Review unacknowledged writes before retrying.')
            break
          }
        }
        if (output.counts.history > 0) output.imported.push('history')
      }
    }
  }
  // A thrown call may have partially written, and empty-folder imports can
  // mutate the tree even with a zero URL count. Flush every attempted write.
  if (attemptedWrite) {
    if (!browserSession.flushProfileStores) {
      output.warnings.push('Native profile-store flush is unavailable; import acknowledgement does not confirm durable flush.')
    } else {
      try { await browserSession.flushProfileStores() }
      catch { output.warnings.push('Firefox data writes were attempted, but durable profile-store flush failed. Review before retrying.') }
    }
  }
  return output
}
