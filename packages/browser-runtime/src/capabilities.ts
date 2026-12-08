export interface CapabilityDescriptor {
  id: string
  title: string
  commands: readonly { id: string; title: string }[]
}
export interface WindowCapability {
  execute(command: string, argument: unknown): Promise<unknown>
  dispose(): void
}
export interface CapabilityRegistration {
  descriptor: CapabilityDescriptor
  load(signal: AbortSignal): Promise<WindowCapability>
}

/** Descriptions are cheap; implementations load on first command or explicit preparation. */
export class WindowCapabilities {
  private readonly abort = new AbortController()
  private readonly registrations = new Map<string, CapabilityRegistration>()
  private readonly loading = new Map<string, Promise<WindowCapability>>()
  private readonly loaded = new Map<string, WindowCapability>()
  readonly descriptors: readonly CapabilityDescriptor[]

  constructor(registrations: readonly CapabilityRegistration[] = []) {
    this.descriptors = Object.freeze(registrations.map(registration => {
      const { descriptor } = registration
      if (!descriptor.id || this.registrations.has(descriptor.id)) throw Error('Duplicate or empty capability id')
      if (new Set(descriptor.commands.map(command => command.id)).size !== descriptor.commands.length
        || descriptor.commands.some(command => !command.id)) throw Error('Duplicate or empty capability command')
      const immutable = Object.freeze({ ...descriptor,
        commands: Object.freeze(descriptor.commands.map(command => Object.freeze({ ...command }))),
      })
      this.registrations.set(descriptor.id, { descriptor: immutable, load: registration.load })
      return immutable
    }))
  }

  async execute(id: string, command: string, argument?: unknown,
    authorize: () => boolean = () => true): Promise<unknown> {
    if (this.abort.signal.aborted) throw Error('Window capabilities are disposed')
    if (!authorize()) throw Error('Capability command is not authorized')
    const registration = this.registrations.get(id)
    if (!registration?.descriptor.commands.some(value => value.id === command)) throw Error('Unsupported capability command')
    // Input-critical capabilities prepared at window readiness must claim
    // native focus in the shortcut's stack, before the next keyboard event.
    const loaded = this.loaded.get(id)
    if (loaded) return loaded.execute(command, argument)
    const service = await this.load(id)
    if (this.abort.signal.aborted) throw Error('Window capabilities are disposed')
    if (!authorize()) throw Error('Capability command is not authorized')
    return service.execute(command, argument)
  }

  /** Opt-in preparation for core input; optional services remain demand-loaded. */
  async prepare(id: string): Promise<void> { await this.load(id) }

  private load(id: string): Promise<WindowCapability> {
    if (this.abort.signal.aborted) return Promise.reject(Error('Window capabilities are disposed'))
    const registration = this.registrations.get(id)
    if (!registration) return Promise.reject(Error('Unsupported capability'))
    let pending = this.loading.get(id)
    if (!pending) {
      pending = Promise.resolve().then(() => {
        if (this.abort.signal.aborted) throw Error('Window capabilities are disposed')
        return registration.load(this.abort.signal)
      }).then(service => {
        if (this.abort.signal.aborted) { service.dispose(); throw Error('Window capabilities are disposed') }
        this.loaded.set(id, service)
        return service
      })
      this.loading.set(id, pending)
      void pending.catch(() => { if (this.loading.get(id) === pending) this.loading.delete(id) })
    }
    return pending
  }

  dispose(): void {
    if (this.abort.signal.aborted) return
    this.abort.abort()
    const services = [...this.loaded.values()]
    this.loaded.clear()
    this.loading.clear()
    // Release every service even when one implementation has faulty cleanup.
    const errors: unknown[] = []
    for (const service of services) try { service.dispose() } catch (error) { errors.push(error) }
    if (errors.length) throw new AggregateError(errors, 'Capability disposal failed')
  }
}
