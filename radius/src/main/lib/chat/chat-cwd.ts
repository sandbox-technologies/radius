import * as electron from 'electron'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { writeJsonAtomic } from '../encoding/safe-utf8.ts'

import { slugify, todayStamp } from './chat-folder-name.ts'
import { harnessWorkspaceForChat } from './harness-workspace.ts'

export { slugify }

const LOG = '[browser-shell:chat-cwd]'

interface CwdMap {
  [chatId: string]: string
}

let cached: CwdMap | null = null
let cachedMoved: CwdMap | null = null

function mapPath(): string {
  const userData = process.env.RADIUS_USER_DATA_PATH ?? electron.app?.getPath?.('userData') ?? join(homedir(), '.browser-shell')
  return join(userData, 'chat-cwd-map.json')
}

function movedMapPath(): string {
  const userData = process.env.RADIUS_USER_DATA_PATH ?? electron.app?.getPath?.('userData') ?? join(homedir(), '.browser-shell')
  return join(userData, 'chat-moved-cwd-map.json')
}

function loadMovedMap(): CwdMap {
  if (cachedMoved) return cachedMoved
  try {
    const raw = readFileSync(movedMapPath(), 'utf8')
    cachedMoved = JSON.parse(raw) as CwdMap
    return cachedMoved
  } catch {
    cachedMoved = {}
    return cachedMoved
  }
}

function persistMovedMap(): void {
  if (!cachedMoved) return
  try {
    const filePath = movedMapPath()
    const dir = filePath.slice(0, filePath.lastIndexOf('/'))
    if (dir && !existsSync(dir)) mkdirSync(dir, { recursive: true })
    writeJsonAtomic(filePath, cachedMoved, { space: 2, trailingNewline: false })
  } catch (err) {
    console.warn(`${LOG} persist moved map failed:`, err)
  }
}

/**
 * Returns the persisted local directory chosen via `switch_workspace("local", path)`
 * for either a standalone chat or a project chat, if it still exists on disk.
 */
export function lookupMovedLocalCwdForChat(chatId: string): string | null {
  const normalized = chatId.trim()
  if (!normalized) return null
  const map = loadMovedMap()
  const hit = map[normalized]
  return hit && existsSync(hit) ? hit : null
}

/** Persists or clears the moved local working folder for a chat across Radius restarts. */
export function setMovedLocalCwdForChat(chatId: string, cwdPath: string | null): void {
  const normalizedId = chatId.trim()
  if (!normalizedId) return
  const map = loadMovedMap()
  if (!cwdPath || !cwdPath.trim()) {
    if (normalizedId in map) {
      delete map[normalizedId]
      persistMovedMap()
    }
    return
  }
  const normalizedPath = cwdPath.trim()
  if (map[normalizedId] === normalizedPath) return
  map[normalizedId] = normalizedPath
  persistMovedMap()
}

function loadMap(): CwdMap {
  if (cached) return cached
  try {
    const raw = readFileSync(mapPath(), 'utf8')
    cached = JSON.parse(raw) as CwdMap
    return cached
  } catch {
    cached = {}
    return cached
  }
}

function persistMap(): void {
  if (!cached) return
  try {
    const path = mapPath()
    const dir = path.slice(0, path.lastIndexOf('/'))
    if (dir && !existsSync(dir)) mkdirSync(dir, { recursive: true })
    writeJsonAtomic(path, cached, { space: 2, trailingNewline: false })
  } catch (err) {
    console.warn(`${LOG} persist failed:`, err)
  }
}

export function lookupExistingCwdForChat(chatId: string): string | null {
  const normalized = chatId.trim()
  if (!normalized) return null
  const map = loadMap()
  if (map[normalized] && existsSync(map[normalized])) {
    return map[normalized]
  }
  const harnessWorkspace = harnessWorkspaceForChat(normalized)
  if (harnessWorkspace && existsSync(harnessWorkspace)) {
    return harnessWorkspace
  }
  return null
}

/** Updates the persisted local working folder for a standalone chat (e.g. after `switch_workspace("local", path)`). */
export function setCwdForChat(chatId: string, cwdPath: string): void {
  const normalizedId = chatId.trim()
  const normalizedPath = cwdPath.trim()
  if (!normalizedId || !normalizedPath) return
  const map = loadMap()
  if (map[normalizedId] === normalizedPath) return
  map[normalizedId] = normalizedPath
  persistMap()
}

export function resolveCwdForChat(chatId: string, chatTitle?: string): string {
  const map = loadMap()
  if (map[chatId] && existsSync(map[chatId])) {
    return map[chatId]
  }

  // Eval runs: one directory per chat under the harness's root, not the dated
  // Documents folder below (see harness-workspace.ts).
  const harnessWorkspace = harnessWorkspaceForChat(chatId)
  if (harnessWorkspace) {
    mkdirSync(harnessWorkspace, { recursive: true })
    map[chatId] = harnessWorkspace
    persistMap()
    return harnessWorkspace
  }

  const baseRoot = join(homedir(), 'Documents', 'Radius')
  const slug = slugify(chatTitle || chatId)
  let candidate = join(baseRoot, `${todayStamp()}-${slug}`)
  if (existsSync(candidate) && map[chatId] !== candidate) {
    const suffix = chatId.replace(/[^a-z0-9]/gi, '').slice(0, 8) || Date.now().toString(36)
    candidate = `${candidate}-${suffix}`
  }
  try {
    mkdirSync(candidate, { recursive: true })
  } catch (err) {
    console.warn(`${LOG} failed to create ${candidate}:`, err)
    candidate = join(process.env.RADIUS_USER_DATA_PATH ?? electron.app?.getPath?.('userData') ?? homedir(), 'chat-fallback', slug)
    mkdirSync(candidate, { recursive: true })
  }

  map[chatId] = candidate
  persistMap()
  return candidate
}
