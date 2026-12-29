import { app, BrowserWindow, type Cookie, type Session } from 'electron'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { existingOtherBookmarks, liveOtherBookmarks, planBookmarkMerge, savedBookmarkIds, type LiveBookmark } from './bookmark-merge'
import type {
  ImportBatch,
  ImportCookie,
  ImportDestinationWriter,
  ImportWriteResult,
} from './models'

class CookieStoreInterrupted extends Error {}
class BookmarksNotSaved extends Error {}
/** The engine saves its bookmark file a few seconds after a change. */
export const bookmarkSaveWait = { totalMs: 6000, pollMs: 200 }
const COOKIE_WRITE_SLICE = 250
async function cookieStoreOperation(
  operation: () => Promise<void>,
): Promise<void> {
  let cleanup = () => {}
  try {
    await new Promise<void>((resolve, reject) => {
      const onExit = (
        _event: unknown,
        details: { type: string; serviceName?: string },
      ) => {
        if (
          details.type === 'Utility' &&
          details.serviceName === 'network.mojom.NetworkService'
        )
          reject(new CookieStoreInterrupted())
      }
      const timer = setTimeout(
        () => reject(new CookieStoreInterrupted()),
        15000,
      )
      app.on('child-process-gone', onExit)
      cleanup = () => {
        clearTimeout(timer)
        app.removeListener('child-process-gone', onExit)
      }
      Promise.resolve().then(operation).then(resolve, reject)
    })
  } finally {
    cleanup()
  }
}

/** A cookie is the same cookie when its name, scope, path and partition match.
 * A host-only cookie and a domain cookie of the same name are distinct, and so
 * are the two partitions of one top-level site (with and without a cross-site
 * ancestor; the engine assumes one when the value is absent). */
export function cookieIdentity(cookie: Pick<Cookie, 'name' | 'domain' | 'hostOnly' | 'path' | 'partitionKey'>): string {
  return JSON.stringify([
    cookie.name,
    (cookie.domain ?? '').replace(/^\./, '').toLowerCase(),
    cookie.hostOnly ? 'host' : 'domain',
    cookie.path || '/',
    cookie.partitionKey?.topLevelSite ?? '',
    cookie.partitionKey ? cookie.partitionKey.hasCrossSiteAncestor ?? true : '',
  ])
}
function importCookieIdentity(entry: ImportCookie): string | undefined {
  let host = entry.domain
  if (!host) {
    try { host = new URL(entry.url).hostname } catch { return undefined }
  }
  const partitionKey = typeof entry.partitionKey === 'object' ? entry.partitionKey : undefined
  return cookieIdentity({ name: entry.name, domain: host, hostOnly: !entry.domain, path: entry.path, partitionKey })
}

/** Uses Chromium's own autofill service through the privileged Settings API.
 * No direct writes to Web Data, no separate Radius vault, and no preflight secrets.
 * The WebUI exists only during the confirmed import and is never shown.
 */
export class ChromiumDestinationWriter implements ImportDestinationWriter {
  private window?: BrowserWindow
  constructor(private session: Session) {}
  async close(): Promise<void> {
    this.window?.destroy()
    this.window = undefined
  }
  async write(batch: ImportBatch): Promise<ImportWriteResult> {
    if (!batch.entries.length) return { count: 0, skipped: 0, warnings: [] }
    if (batch.kind === 'addresses' || batch.kind === 'cards')
      return this.writeAutofill(batch)
    if (batch.kind === 'cookies') return this.writeCookies(batch.entries)
    if (batch.kind === 'bookmarks') return this.writeBookmarks(batch.entries)
    const method = {
      passwords: 'importPasswords',
      cookies: 'importCookies',
      history: 'importHistory',
    }[batch.kind] as 'importPasswords'
    const write = this.session[method]
    if (typeof write !== 'function')
      throw new Error(`This Radius engine cannot import ${batch.kind}.`)
    const result = await write.call(
      this.session,
      batch.entries as Parameters<typeof write>[0],
      { conflictPolicy: 'skip' },
    )
    const skipped = (result.skipped ?? []).reduce(
      (sum, item) => sum + (item.count ?? 0),
      0,
    )
    // The engine reports why it skipped a record only as text.
    const duplicate = (item: { reason: string }): boolean => /duplicat|already|conflict/i.test(item.reason)
    const duplicates = (result.skipped ?? []).filter(duplicate).reduce(
      (sum, item) => sum + (item.count ?? 0),
      0,
    )
    const warnings = [
      ...(result.warnings ?? []),
      ...(result.skipped ?? [])
        .filter((item) => !duplicate(item))
        .map((item) => item.reason),
    ]
    if (!result.success && !warnings.length)
      warnings.push(`Couldn’t save ${batch.kind}.`)
    return { count: result.counts?.[batch.kind] ?? 0, skipped, ...(duplicates ? { duplicates } : {}), warnings }
  }
  private async writeBookmarks(
    entries: Extract<ImportBatch, { kind: 'bookmarks' }>['entries'],
  ): Promise<ImportWriteResult> {
    if (typeof this.session.importBookmarks !== 'function')
      throw new Error('This Radius engine cannot import bookmarks.')
    // Native bookmark insertion is not an upsert, even with conflictPolicy:
    // 'skip'. Bringing the same browser in again would double every folder,
    // so what the destination already holds is left out here. An unreadable
    // destination is treated as empty, exactly as a first import.
    let existing: Awaited<ReturnType<ChromiumDestinationWriter['existingBookmarks']>>
    try {
      existing = await this.existingBookmarks()
    } catch (error) {
      if (!(error instanceof BookmarksNotSaved)) throw error
      // Nothing was written, so unlike a failed insertion this can be repeated.
      return { count: 0, skipped: 0, warnings: ['Bookmarks here are still being saved. Try again in a moment.'] }
    }
    const plan = planBookmarkMerge(entries, existing)
    const untouched = plan.batches.length === 1 && !plan.batches[0].parentId
      && plan.batches[0].nodes.length === entries.length
    const notes = plan.alreadyPresent
      ? [plan.alreadyPresent === 1
          ? '1 bookmark was already here and was left as it is.'
          : `${plan.alreadyPresent} bookmarks were already here and were left as they are.`]
      : []
    // Once called it may have created folders/URLs before failing.
    // Never replay this stage on a retry of another store in the same job.
    try {
      let count = 0, skipped = 0, empty = 0, failed = false
      const warnings: string[] = []
      for (const batch of plan.batches) {
        const result = untouched
          ? await this.session.importBookmarks(entries)
          : await this.session.importBookmarks(batch.nodes, batch.parentId ? { parentId: batch.parentId } : undefined)
        count += result.counts?.bookmarkUrls ?? result.counts?.bookmarks ?? 0
        skipped += (result.skipped ?? []).reduce((sum, item) => sum + (item.count ?? 0), 0)
        empty += (result.skipped ?? []).filter(item => item.reason === 'empty-node')
          .reduce((sum, item) => sum + (item.count ?? 0), 0)
        warnings.push(
          ...(result.warnings ?? []),
          ...(result.skipped ?? []).filter(item => item.reason !== 'empty-node').map(item => item.reason),
        )
        if (!result.success) failed = true
      }
      if (failed && !warnings.length) warnings.push('Couldn’t finish saving bookmarks.')
      return {
        count,
        skipped,
        warnings: [...new Set(warnings)],
        notes: [...notes, ...(empty
          ? [empty === 1 ? '1 empty bookmark folder was skipped.' : `${empty} empty bookmark folders were skipped.`]
          : [])],
        retryable: false,
      }
    } catch {
      return {
        count: 0, skipped: 0, retryable: false,
        warnings: ['Bookmark import was interrupted. Some bookmarks may already have been added; review them before starting another import.'],
      }
    }
  }
  /** What Other Bookmarks holds right now, read from the live bookmark model.
   * The profile's saved bookmark file is the only place the numeric folder
   * ids are readable, and the engine writes it a few seconds after a change,
   * so this waits until the file knows every bookmark the model holds. Its
   * names, links and nesting are never used: they may be a moment old. */
  private async existingBookmarks() {
    const path = typeof this.session.getStoragePath === 'function' ? this.session.getStoragePath() : null
    const saved = () => {
      try { return path ? readFileSync(join(path, 'Bookmarks'), 'utf8') : undefined } catch { return undefined }
    }
    let live: LiveBookmark[] | undefined
    try {
      if (typeof this.session.syncBookmarks === 'function') live = await this.session.syncBookmarks()
    } catch { /* The model cannot be read here; the file is used as it is. */ }
    if (!live) {
      const text = saved()
      return text ? existingOtherBookmarks(text) : undefined
    }
    // No bookmarks at all: a plain first import, whatever the file says.
    if (!live.length) return undefined
    // What is here is read from the live model. The file is needed only for
    // the numeric id of each folder, so it has to have caught up as far as
    // knowing every bookmark the model holds; its names and links are not used.
    const deadline = Date.now() + bookmarkSaveWait.totalMs
    for (;;) {
      const text = saved()
      const ids = text ? savedBookmarkIds(text) : undefined
      if (ids && live.every(node => ids.has(node.id.toLowerCase()))) {
        const existing = liveOtherBookmarks(live, ids)
        if (existing) return existing
      }
      if (Date.now() >= deadline) throw new BookmarksNotSaved()
      await new Promise<void>((resolve) => setTimeout(resolve, bookmarkSaveWait.pollMs))
    }
  }
  private async writeCookies(
    entries: ImportCookie[],
  ): Promise<ImportWriteResult> {
    let count = 0,
      skipped = 0,
      kept = 0
    const warnings: string[] = []
    const interrupted = (): ImportWriteResult => ({
      count,
      skipped: entries.length - count - kept,
      warnings: ['The browser stopped responding while saving sign-ins. Try again.'],
    })
    // Fill in what is missing; never replace. A cookie already in this profile
    // may be a newer session than the source browser's copy, and overwriting
    // it would sign the user out of a site they are using here. Expired
    // cookies are not returned, so a stale sign-in is still refreshed.
    let present = new Set<string>()
    try {
      await cookieStoreOperation(async () => {
        present = new Set((await this.session.cookies.get({})).map(cookieIdentity))
      })
    } catch (error) {
      if (error instanceof CookieStoreInterrupted) return interrupted()
      throw error
    }
    for (const entry of entries) {
      const identity = importCookieIdentity(entry)
      if (identity && present.has(identity)) {
        kept++
        continue
      }
      // cookies.set retains partition identity and native creation/access times.
      try {
        await cookieStoreOperation(() => this.session.cookies.set(entry))
        count++
        if (identity) present.add(identity)
        // Thousands of back-to-back store calls keep the main thread from
        // ever going idle, and AppKit only draws when it does: progress would
        // not appear until the last cookie. A real pause every so often lets
        // Settings repaint and stay responsive.
        if (count % COOKIE_WRITE_SLICE === 0) await new Promise<void>((resolve) => setTimeout(resolve, 4))
      } catch (error) {
        if (error instanceof CookieStoreInterrupted) return interrupted()
        skipped++
        warnings.push('Some sign-ins were rejected by the browser.')
      }
    }
    let flushed = true
    try {
      await cookieStoreOperation(() => this.session.cookies.flushStore())
    } catch {
      flushed = false
      warnings.push('The browser could not finish saving sign-ins. Try again.')
    }
    return {
      count,
      skipped,
      warnings: [...new Set(warnings)],
      ...(kept ? { notes: [kept === 1
        ? '1 sign-in was already here and was left as it is.'
        : `${kept} sign-ins were already here and were left as they are.`] } : {}),
      // A refused cookie is refused again on retry; only an unfinished save is worth repeating.
      ...(skipped && flushed ? { retryable: false } : {}),
    }
  }
  private async writeAutofill(
    batch: Extract<ImportBatch, { kind: 'cards' | 'addresses' }>,
  ): Promise<ImportWriteResult> {
    if (!this.window) {
      // Profile setup already enables this native Settings surface. Never widen
      // an existing profile's policy just to perform a write.
      if (!this.session.isChromeWebUIEnabled())
        throw new Error(
          'Enable native browser Settings for this profile to import autofill.',
        )
      this.window = new BrowserWindow({
        show: false,
        webPreferences: {
          session: this.session,
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
        },
      })
      this.window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      this.window.webContents.on('will-navigate', (event, url) => {
        if (!url.startsWith('chrome://settings/')) event.preventDefault()
      })
      await this.window.loadURL('chrome://settings/addresses')
    }
    if (!this.window.webContents.getURL().startsWith('chrome://settings/'))
      throw new Error('The native Settings service is unavailable.')
    // Data is JSON encoded, never interpolated as source text or placed in a URL.
    return this.window.webContents.executeJavaScript(
      `(${AUTOFILL_WRITER_SCRIPT})(${JSON.stringify(batch)})`,
    )
  }
}

/** Serialized into a trusted chrome://settings renderer; keep it self-contained. */
export const AUTOFILL_WRITER_SCRIPT = String.raw`async function (batch) {
  const api = globalThis.chrome?.autofillPrivate
  if (!api) throw new Error('The native autofill service is unavailable.')
  const card = batch.kind === 'cards'
  const get = () => card ? api.getCreditCardList() : api.getAddressList()
  const key = (item) => card
    ? String(item.cardNumber ?? '').replace(/\D/g, '')
    : JSON.stringify((item.fields ?? []).map((f) => [f.type, String(f.value).trim().toLocaleLowerCase()]).filter((f) => f[1]).sort((a, b) => a[0].localeCompare(b[0])))
  const existing = await get()
  const seen = new Set(existing.map(key))
  let count = 0, skipped = 0, duplicates = 0
  const warnings = []
  for (const entry of batch.entries) {
    const identity = key(entry)
    if (seen.has(identity)) { skipped++; duplicates++; continue }
    if (card && (!/^\d{12,19}$/.test(identity) || !/^\d{4}$/.test(entry.expirationYear) || Number(entry.expirationMonth) < 1 || Number(entry.expirationMonth) > 12)) {
      skipped++; warnings.push('Some cards have invalid numbers or expiration dates.'); continue
    }
    try {
      if (card) await api.saveCreditCard({ ...entry, cardNumber: identity })
      else await api.saveAddress(entry)
      // A completed API call may precede the PersonalDataManager notification.
      let saved = false
      for (let i = 0; i < 40; i++) {
        if ((await get()).some((item) => key(item) === identity)) { saved = true; break }
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      if (!saved) throw new Error('Store did not confirm the write')
      seen.add(identity); count++
    } catch { skipped++; warnings.push('Couldn’t save some ' + (card ? 'cards' : 'addresses') + '. Try again.') }
  }
  return { count, skipped, ...(duplicates ? { duplicates } : {}), warnings: [...new Set(warnings)] }
}`
