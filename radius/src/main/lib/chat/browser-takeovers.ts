import { readFileSync } from 'node:fs'
import { writeJsonAtomic } from '@main/lib/encoding/safe-utf8'
import { radiusBrowserStatePath } from '../persistence/radius-browser-state'

const FILE = 'browser-takeovers.json'
// A turn can end while no desktop is running, so its id is never removed.
const LIMIT = 100

/** Turns whose browser the user took over. Saved by the desktop, so a restart
 * keeps the takeover whichever radiusd build is still running the turn. The
 * file is read each time because an overlapping desktop can write it too. */
export class BrowserTakeovers {
  // Still denies the agent in this process if the file cannot be written.
  private readonly local = new Set<string>()

  private read(): string[] {
    try {
      const saved: unknown = JSON.parse(readFileSync(radiusBrowserStatePath(FILE), 'utf8'))
      return Array.isArray(saved) ? saved.filter(id => typeof id === 'string') : []
    } catch {
      // Nothing saved yet, or an unreadable file.
      return []
    }
  }

  private write(ids: string[]) {
    try {
      writeJsonAtomic(radiusBrowserStatePath(FILE), ids.slice(-LIMIT))
    } catch (error) {
      console.warn('[browser] Could not save takeover', error)
    }
  }

  has(turnId: string) {
    return this.local.has(turnId) || this.read().includes(turnId)
  }

  add(turnId: string) {
    this.local.add(turnId)
    const ids = this.read()
    if (!ids.includes(turnId)) this.write([...ids, turnId])
  }

  delete(turnId: string) {
    this.local.delete(turnId)
    const ids = this.read()
    if (ids.includes(turnId)) this.write(ids.filter(id => id !== turnId))
  }
}
