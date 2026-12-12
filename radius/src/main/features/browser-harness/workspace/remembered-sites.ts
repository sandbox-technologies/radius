import { randomUUID } from 'node:crypto'
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const MAX_SITES = 256
const MAX_ACCOUNTS = 8
const MAX_RETURNED_SITES = 12
const REFRESH_INTERVAL_MS = 5 * 60 * 1000
const EMAIL = /^[a-z0-9._+'-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i
const HANDLE = /^@[a-z0-9_.-]{1,32}$/i

type RememberedAccount = { accountLabel?: string; lastVerifiedAt: number }
type RememberedSite = { origin: string; lastVisitedAt: number; accounts: RememberedAccount[] }

export function rememberedSiteOrigin(rawUrl: string): string | null {
  const url = URL.parse(rawUrl)
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return null
  return url.origin
}

export function parseRememberedSiteHost(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const host = value.trim().toLowerCase()
  if (!/^(?:[a-z0-9-]+\.)*[a-z0-9-]+$/.test(host) || host.length > 253) return undefined
  return host
}

function isAccountLabel(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 254 && (EMAIL.test(value) || HANDLE.test(value))
}

function isTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function parseAccount(value: unknown): RememberedAccount | null {
  if (!value || typeof value !== 'object') return null
  const { accountLabel, lastVerifiedAt } = value as Partial<RememberedAccount>
  if (!isTimestamp(lastVerifiedAt) || (accountLabel !== undefined && !isAccountLabel(accountLabel))) return null
  return { accountLabel, lastVerifiedAt }
}

function parseSite(value: unknown): RememberedSite | null {
  if (!value || typeof value !== 'object') return null
  const { origin, lastVisitedAt, accounts } = value as Partial<RememberedSite>
  if (typeof origin !== 'string' || rememberedSiteOrigin(origin) !== origin || !isTimestamp(lastVisitedAt) || !Array.isArray(accounts)) return null
  return { origin, lastVisitedAt, accounts: accounts.map(parseAccount).filter(account => account !== null).slice(0, MAX_ACCOUNTS) }
}

function storeFile(storagePath: string): string {
  return path.join(storagePath, 'radius-remembered-sites.json')
}

function loadSites(storagePath: string): RememberedSite[] {
  try {
    const records: unknown = JSON.parse(readFileSync(storeFile(storagePath), 'utf8'))
    return Array.isArray(records) ? records.map(parseSite).filter(site => site !== null) : []
  } catch {
    return []
  }
}

// Signed-in sites should still surface after a run of public visits.
function compareSites(left: RememberedSite, right: RememberedSite): number {
  return Number(right.accounts.length > 0) - Number(left.accounts.length > 0)
    || right.lastVisitedAt - left.lastVisitedAt
}

export function listRememberedSites(storagePath: string, hostname?: string): RememberedSite[] {
  return loadSites(storagePath)
    .filter(site => !hostname || new URL(site.origin).hostname === hostname)
    .sort(compareSites)
    .slice(0, MAX_RETURNED_SITES)
}

export function rememberSiteVisit(
  storagePath: string,
  url: string,
  verifiedAccount?: { accountLabel?: unknown },
  now = Date.now(),
): boolean {
  const origin = rememberedSiteOrigin(url)
  if (!origin) return false
  const accountLabel = verifiedAccount?.accountLabel
  if (accountLabel !== undefined && !isAccountLabel(accountLabel)) return false
  const sites = loadSites(storagePath)
  const previous = sites.find(site => site.origin === origin)
  const accounts = previous?.accounts ?? []
  const existing = accounts.find(account => account.accountLabel === accountLabel)
  if (!verifiedAccount && previous && now - previous.lastVisitedAt < REFRESH_INTERVAL_MS) return true
  if (verifiedAccount && existing && now - existing.lastVerifiedAt < REFRESH_INTERVAL_MS) return true
  const nextAccounts = verifiedAccount
    ? [{ accountLabel, lastVerifiedAt: now }, ...accounts.filter(account => account.accountLabel !== accountLabel)]
    : accounts
  const nextSite = { origin, lastVisitedAt: now, accounts: nextAccounts.slice(0, MAX_ACCOUNTS) }

  const file = storeFile(storagePath)
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    const records = [nextSite, ...sites.filter(site => site.origin !== origin)].sort(compareSites).slice(0, MAX_SITES)
    writeFileSync(temporary, JSON.stringify(records), { mode: 0o600, flag: 'wx' })
    renameSync(temporary, file)
    return true
  } catch {
    try { rmSync(temporary, { force: true }) } catch { /* Best-effort cleanup. */ }
    return false
  }
}
