// Persistent anonymous install id, main-process side. Stored as plain text
// under `userData/install-id` so it survives browser-shell restarts.

import { runtimeHost } from '../runtime-host'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'

let cached: string | null = null

function installIdPath(): string {
  const userData = runtimeHost().userDataPath
  return join(userData, 'install-id')
}

export function getInstallId(): string {
  if (cached) return cached
  const path = installIdPath()
  try {
    if (existsSync(path)) {
      const raw = readFileSync(path, 'utf8').trim()
      if (raw.length > 0) {
        cached = raw
        return cached
      }
    }
  } catch {
    /* fall through to creation */
  }
  const fresh = randomUUID()
  try {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, fresh, 'utf8')
  } catch (err) {
    console.warn('[browser-shell:install-id] persist failed:', err)
  }
  cached = fresh
  return cached
}
