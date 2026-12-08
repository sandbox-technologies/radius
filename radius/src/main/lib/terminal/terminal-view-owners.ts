/** Cross-renderer ownership belongs in main, not in a renderer module singleton. */
export class TerminalViewOwners {
  private readonly owners = new Map<string, Set<string>>()
  private readonly responders = new Map<string, string>()
  private readonly sizes = new Map<string, Map<string, { cols: number; rows: number }>>()

  attach(terminalId: string, ownerId: string | undefined): void {
    if (!ownerId) return
    const owners = this.owners.get(terminalId) ?? new Set<string>()
    owners.add(ownerId)
    this.owners.set(terminalId, owners)
    if (!this.responders.has(terminalId)) this.responders.set(terminalId, ownerId)
  }

  /** True only when an existing final owner was released. Unknown releases cannot kill a session. */
  release(terminalId: string, ownerId: string): boolean {
    const owners = this.owners.get(terminalId)
    if (!owners?.delete(ownerId)) return false
    this.sizes.get(terminalId)?.delete(ownerId)
    if (owners.size === 0) {
      this.clear(terminalId)
      return true
    }
    const next = owners.values().next().value
    if (this.responders.get(terminalId) === ownerId && next) this.responders.set(terminalId, next)
    return false
  }

  control(terminalId: string, ownerId: string | undefined): void {
    if (ownerId && this.owners.get(terminalId)?.has(ownerId)) this.responders.set(terminalId, ownerId)
  }

  has(terminalId:string, ownerId:string):boolean {return this.owners.get(terminalId)?.has(ownerId) === true}

  canRespond(terminalId: string, ownerId: string | undefined): boolean {
    return Boolean(ownerId && this.responders.get(terminalId) === ownerId)
  }

  rememberSize(terminalId: string, ownerId: string, size: { cols: number; rows: number }): void {
    if (!this.has(terminalId, ownerId)) return
    const sizes = this.sizes.get(terminalId) ?? new Map()
    sizes.set(ownerId, { ...size })
    this.sizes.set(terminalId, sizes)
  }

  controllingSize(terminalId: string): { ownerId: string; cols: number; rows: number } | undefined {
    const ownerId = this.responders.get(terminalId)
    const size = ownerId ? this.sizes.get(terminalId)?.get(ownerId) : undefined
    return ownerId && size ? { ownerId, ...size } : undefined
  }

  clear(terminalId: string): void {
    this.owners.delete(terminalId)
    this.responders.delete(terminalId)
    this.sizes.delete(terminalId)
  }
}
