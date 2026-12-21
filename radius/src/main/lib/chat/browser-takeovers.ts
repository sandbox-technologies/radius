import { readFileSync } from 'node:fs'
import { writeJsonAtomic } from '@main/lib/encoding/safe-utf8'
import { radiusBrowserStatePath } from '../persistence/radius-browser-state'

const FILE = 'browser-takeovers.json'
// A turn can end while no desktop is running, so its id is never removed.
const LIMIT = 100

/** Turns whose browser the user took over. Saved by the desktop, so a restart
 * keeps the takeover whichever radiusd build is still running the turn. */
export class BrowserTakeovers {
  private ids?: Set<string>

  private load() {
    if (this.ids) return this.ids
    let saved: unknown
    try {
      saved = JSON.parse(readFileSync(radiusBrowserStatePath(FILE), 'utf8'))
    } catch {
      // Nothing saved yet, or an unreadable file.
    }
    return this.ids = new Set(Array.isArray(saved) ? saved.filter(id => typeof id === 'string') : [])
  }

  private save(ids: Set<string>) {
    try {
      writeJsonAtomic(radiusBrowserStatePath(FILE), [...ids].slice(-LIMIT))
    } catch (error) {
      console.warn('[browser] Could not save takeover', error)
    }
  }

  has(turnId: string) {
    return this.load().has(turnId)
  }

  add(turnId: string) {
    const ids = this.load()
    if (!ids.has(turnId)) this.save(ids.add(turnId))
  }

  delete(turnId: string) {
    const ids = this.load()
    if (ids.delete(turnId)) this.save(ids)
  }
}
