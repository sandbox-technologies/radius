import { app, ipcMain, type IpcMain, type IpcMainInvokeEvent } from 'electron'
import * as channels from '@shared/cloud-agents/viewer-contracts'
import { registerCloudHostBridge, type CloudHostBridge } from '@main/lib/remote-macs/host'
import { cloudAgentsBaseUrl } from '@main/lib/cloud-agents/configuration'
import { getRadiusBrowserBuildMetadata } from '@main/lib/build-metadata'
import { getCloudExecutionBridge, stopCloudExecutionBridge } from './cloud-execution-bridge'
import { loadedCloudVmController, type CloudVmRuntime } from './cloud-vm-runtime-state'

type Handler = Parameters<IpcMain['handle']>[1]
type Module = { cloudVmController: CloudVmRuntime; registerCloudVmCommands(port: Pick<IpcMain, 'handle'>): void }
const commands: string[] = Object.entries(channels)
  .filter(([key]) => key.endsWith('_CHANNEL'))
  .map(([, channel]) => channel)

export interface LazyCloudVmPort {
  ipc: Pick<IpcMain, 'handle'>
  load(): Promise<Module>
  peek(): CloudVmRuntime | undefined
  configured(): boolean
  bridge(value: CloudHostBridge | null): void
  execution(): Pick<CloudHostBridge, 'spawnCloudScript' | 'cloudHostCommand'>
  stopExecution(): void
  report(error: unknown): void
}

/** IPC/host capabilities exist immediately; optional implementations initialize
 * on demand or after native readiness. No late import may start a retired
 * document's VM mutation. Synchronous stream/command APIs keep their contract. */
export function createLazyCloudVmRuntime(port: LazyCloudVmPort) {
  let registered = false, stopped = false, warmed = false
  let pendingHostChanges = 0
  let pending: Promise<Module> | undefined
  const handlers = new Map<string, Handler>()
  const current = () => port.peek()
  const ready = () => {
    if (stopped) return Promise.reject(Error('Cloud runtime is stopped'))
    if (!pending) {
      const attempt = Promise.resolve().then(() => {
        if (stopped) throw Error('Cloud runtime is stopped')
        return port.load()
      }).then(module => {
        if (stopped) throw Error('Cloud runtime is stopped')
        const next = new Map<string, Handler>()
        module.registerCloudVmCommands({ handle(channel, handler) {
          if (!commands.includes(channel) || next.has(channel)) throw Error('Unexpected Cloud VM command')
          next.set(channel, handler)
        } })
        if (next.size !== commands.length) throw Error('Incomplete Cloud VM implementation')
        for (const [channel, handler] of next) handlers.set(channel, handler)
        return module
      })
      pending = attempt
      void attempt.catch(() => { if (pending === attempt) pending = undefined })
    }
    return pending
  }
  const invoke = async <T>(run: (runtime: CloudVmRuntime) => T | Promise<T>): Promise<T> => {
    const module = await ready()
    if (stopped) throw Error('Cloud runtime is stopped')
    return run(module.cloudVmController)
  }
  const dispatch = async (event: IpcMainInvokeEvent, channel: string, args: unknown[]) => {
    const sender = event.sender
    if (stopped || sender.isDestroyed()) throw Error('Cloud requester is no longer available')
    if (event.senderFrame !== sender.mainFrame) throw Error('Cloud requests require the owning document')
    let live = true
    const invalidate = () => { live = false }
    sender.once('did-navigate', invalidate)
    sender.once('render-process-gone', invalidate)
    sender.once('destroyed', invalidate)
    try {
      await ready()
      if (!live || stopped || sender.isDestroyed()) throw Error('Cloud requester is no longer available')
      const handler = handlers.get(channel)
      if (!handler) throw Error('Cloud VM command is not registered')
      return await handler(event, ...args)
    } finally {
      sender.removeListener('did-navigate', invalidate)
      sender.removeListener('render-process-gone', invalidate)
      sender.removeListener('destroyed', invalidate)
    }
  }
  const active = () => { if (stopped) throw Error('Cloud runtime is stopped') }
  return {
    register() {
      if (registered || stopped) return
      registered = true
      for (const channel of commands) port.ipc.handle(channel, (event, ...args) => dispatch(event, channel, args))
      port.bridge({
        listCloudHosts: () => stopped ? [] : current()?.getCachedCloudHosts() ?? [],
        isCloudMacsEnabled: () => !stopped && (current()?.isAccountEnabled() ?? port.configured()),
        ensureCloudHost: options => invoke(value => value.ensureCloudHost(options)),
        spawnCloudScript: (...args) => { active(); return port.execution().spawnCloudScript(...args) },
        cloudHostCommand: (...args) => { active(); return port.execution().cloudHostCommand(...args) },
        onConversationHostChanged: (...args) => {
          if (stopped) return
          // Preserve host-change delivery even when Cloud Macs are disabled:
          // local/SSH conversation-machine UI uses the same application state.
          const loaded = current()
          if (loaded && pendingHostChanges === 0) { loaded.updateConversationMachine(...args); return }
          const [conversationId, host, localCwd] = args
          const capturedHost = host ? { ...host } : null
          pendingHostChanges++
          void invoke(value => value.updateConversationMachine(conversationId, capturedHost, localCwd))
            .catch(port.report).finally(() => { pendingHostChanges-- })
        },
        syncWorkspaceBeforeTurn: async args => {
          if (port.configured()) await invoke(value => value.syncWorkspaceBeforeTurn(args))
        },
        syncWorkspaceAfterTurn: async args => {
          if (port.configured()) await invoke(value => value.syncWorkspaceAfterTurn(args))
        },
        materializeSessionForResume: async args => {
          if (port.configured()) await invoke(value => value.materializeSessionForResume(args))
        },
      })
    },
    async warm() {
      if (stopped || warmed || !port.configured()) return
      warmed = true
      try {
        const value = (await ready()).cloudVmController
        if (stopped) return
        await value.listVms()
        if (!stopped) await value.ensurePeerMeshConnected()
      } catch (error) {
        // Optional warmup has never been a prerequisite for a usable window.
        port.report(error)
      }
    },
    stop() { stopped = true; handlers.clear(); port.stopExecution(); if (registered) port.bridge(null) },
  }
}

const lazy = createLazyCloudVmRuntime({
  ipc: ipcMain,
  load: () => import('./cloud-vm-controller'),
  peek: loadedCloudVmController,
  configured: () => cloudAgentsBaseUrl(process.env, {
    isPackaged: app.isPackaged, releaseChannel: getRadiusBrowserBuildMetadata().releaseChannel,
  }) !== null,
  bridge: registerCloudHostBridge,
  execution: () => getCloudExecutionBridge(async () => (await import('./cloud-vm-controller')).cloudVmController),
  stopExecution: stopCloudExecutionBridge,
  report: error => console.warn('[cloud-vm] Deferred initialization failed', error),
})
export const registerCloudVmHandlers = () => lazy.register()
export const warmCloudVmRuntime = () => lazy.warm()
export const stopCloudVmRuntime = () => lazy.stop()
