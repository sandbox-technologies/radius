import type { BrowserWindowCommand, BrowserWindowEvent, BrowserWindowSnapshot, WindowSessionTransport } from './contracts'

function freeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child)
    Object.freeze(value)
  }
  return value
}

/** Async observation client. Its lifetime never controls the main session. */
export class WindowSessionClient {
  private token: string | null = null
  private off: (() => void) | null = null
  private snapshot: BrowserWindowSnapshot | null = null
  private connecting: Promise<boolean> | null = null
  private readonly listeners = new Set<() => void>()
  private disposed = false
  constructor(private readonly transport: WindowSessionTransport,
    private readonly newToken: () => string = () => crypto.randomUUID(),
    private readonly onError: (error: unknown) => void = console.error) {}

  start(): Promise<boolean> {
    if (this.disposed) return Promise.reject(Error('Window client is disposed'))
    if (this.connecting) return this.connecting
    if (this.token) return Promise.resolve(true)
    const task = this.connect()
    this.connecting = task
    void task.then(() => { if (this.connecting === task) this.connecting = null },
      () => { if (this.connecting === task) this.connecting = null })
    return task
  }

  getSnapshot = (): BrowserWindowSnapshot => {
    if (!this.snapshot || this.disposed) throw Error('Window client has no snapshot')
    return this.snapshot
  }
  subscribe = (listener: () => void): (() => void) => {
    const subscription = () => listener()
    this.listeners.add(subscription)
    return () => { this.listeners.delete(subscription) }
  }
  execute(command: BrowserWindowCommand): Promise<unknown> {
    if (!this.token || this.disposed || this.connecting) return Promise.reject(Error('Window client is disconnected'))
    return this.transport.command(this.token, command)
  }
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.disconnect()
    this.listeners.clear()
    this.snapshot = null
  }
  private disconnect(): void {
    const token = this.token
    this.token = null
    const off = this.off
    this.off = null
    try { off?.() } catch (error) { this.reportError(error) }
    if (token) {
      try { void this.transport.disconnect(token).catch(this.reportError) }
      catch (error) { this.reportError(error) }
    }
  }
  private async connect(): Promise<boolean> {
    const token = this.newToken()
    this.token = token
    let buffered: BrowserWindowEvent[] | null = []
    let overflow = false
    try {
      this.off = this.transport.subscribe(event => {
      if (this.disposed || this.token !== token || event.token !== token) return
      if (buffered) {
        if (buffered.length < 2048) buffered.push(event)
        else overflow = true
      } else if (!this.accept(event)) this.reconnect()
      })
      const initial = await this.transport.connect(token)
      if (this.disposed || this.token !== token) return false
      if (!initial) { this.disconnect(); return false }
      this.snapshot = freeze(initial)
      const events = buffered
      buffered = null
      let coherent = !overflow
      for (const event of events) if (!this.accept(event, false)) { coherent = false; break }
      if (!coherent) throw Error('Window subscription changed too quickly to establish a coherent snapshot')
      this.publish()
      return true
    } catch (error) {
      if (this.token === token) this.disconnect()
      throw error
    }
  }
  private reconnect(): void {
    this.disconnect()
    void (this.connecting ?? Promise.resolve()).then(() => this.start()).catch(this.reportError)
  }
  private accept(event: BrowserWindowEvent, notify = true): boolean {
    if (!this.snapshot) return false
    if (event.type === 'snapshot') {
      if (event.snapshot.revision <= this.snapshot.revision) return true
      this.snapshot = freeze(event.snapshot)
    } else {
      const change = event.change
      if (change.revision <= this.snapshot.revision) return true
      if (change.previousRevision !== this.snapshot.revision) return false
      const previous = this.snapshot.model
      const states = new Map(previous.states.map(state => [state.id, state]))
      for (const id of change.removed) states.delete(id)
      for (const state of change.upserted) states.set(state.id, state)
      const ids = change.ids ?? previous.ids
      this.snapshot = freeze({ sessionId: this.snapshot.sessionId, capabilities: this.snapshot.capabilities,
        revision: change.revision, model: { ...previous,
        revision: change.nativeRevision, layoutRevision: change.layoutRevision, activeTabId: change.activeTabId,
        ids, states: ids.flatMap(id => { const state = states.get(id); return state ? [state] : [] }),
        groups: change.groups ?? previous.groups, layout: change.layout ?? previous.layout,
      } })
    }
    if (notify) this.publish()
    return true
  }
  private publish(): void {
    for (const listener of [...this.listeners]) {
      if (this.listeners.has(listener)) try { listener() } catch (error) { this.reportError(error) }
    }
  }
  private readonly reportError = (error: unknown): void => {
    try { this.onError(error) } catch { /* Diagnostics must not interrupt other adapters or cleanup. */ }
  }
}
