// Single source of truth for the LLM-replay subsystem in the main
// process. Owns the proxy lifecycle, tracks recording/replay state,
// exposes IPC for the dev menu, and reads env vars at startup so CI
// (Playwright) can drive everything without IPC.
//
// The agent runtime adapters import `getReplayBaseUrls()` and
// `isReplayActive()` to decide whether to inject base URLs / fake
// credentials into spawned subprocesses. Nothing renderer-side
// imports this module.

import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

import {
  REPLAY_ACTIVATE_REPLAY_CHANNEL,
  REPLAY_GET_STATUS_CHANNEL,
  REPLAY_LIST_SCENARIOS_CHANNEL,
  REPLAY_OPEN_FIXTURES_FOLDER_CHANNEL,
  REPLAY_START_RECORDING_CHANNEL,
  REPLAY_STATUS_CHANGED_EVENT,
  REPLAY_STOP_CHANNEL,
  type ReplayActivateRequest,
  type ReplayActivateResponse,
  type ReplayManifest,
  type ReplayMode,
  type ReplayScenarioInfo,
  type ReplayStats,
  type ReplayStatus,
} from '@shared/replay/contracts'

import type { ReplayProxy } from './replay-proxy'
import { ReplayStore } from './replay-store'

const LOG = '[browser-shell:replay-controller]'

interface ReplayInternalState {
  mode: ReplayMode
  scenario: string | null
  rapid: boolean
  manifest: ReplayManifest | null
  stats: ReplayStats
}

export type ReplayStateListener = (status: ReplayStatus) => void

/**
 * Hook a long-lived runtime can register so it gets a chance to drop
 * its cached subprocesses whenever the proxy URL or scenario changes
 * (the env vars baked into a running subprocess are stale at that
 * point). Hooks are best-effort; failures are swallowed.
 */
export type ReplayRuntimeReset = () => void | Promise<void>

export class ReplayController {
  private readonly store: ReplayStore
  private proxy: ReplayProxy | null = null
  private readonly loadProxy: () => Promise<typeof ReplayProxy>
  private transitions: Promise<unknown> = Promise.resolve()
  private readonly listeners = new Set<ReplayStateListener>()
  private readonly resetHooks = new Set<ReplayRuntimeReset>()
  private state: ReplayInternalState = {
    mode: 'off',
    scenario: null,
    rapid: false,
    manifest: null,
    stats: { recorded: 0, replayed: 0, unmatched: 0, passthrough: 0 },
  }

  constructor(options: { fixturesRoot?: string; loadProxy?: () => Promise<typeof ReplayProxy> } = {}) {
    const root = options.fixturesRoot ?? resolveFixturesRoot()
    this.store = new ReplayStore(root)
    this.loadProxy = options.loadProxy ?? (async () => (await import('./replay-proxy')).ReplayProxy)
  }

  private async getProxy(): Promise<ReplayProxy> {
    if (this.proxy) return this.proxy
    const Proxy = await this.loadProxy()
    this.proxy = new Proxy({
      store: this.store,
      getMode: () => this.state.mode,
      getScenario: () => this.state.scenario,
      getRapid: () => this.state.rapid,
      getManifest: () => this.state.manifest,
      onStats: (delta) => this.bumpStats(delta),
      onManifestUpdate: (m) => {
        this.state.manifest = m
        this.notify()
      },
    })
    return this.proxy
  }

  private transition<T>(run: () => Promise<T>): Promise<T> {
    const result = this.transitions.then(run)
    this.transitions = result.catch(() => {})
    return result
  }

  getStatus(): ReplayStatus {
    return {
      mode: this.state.mode,
      scenario: this.state.scenario,
      fixturesRoot: this.store.getRoot(),
      proxyUrl: this.proxy?.getUrl() ?? null,
      rapid: this.state.rapid,
      stats: { ...this.state.stats },
    }
  }

  /** True iff agent runtimes should be pointed at the proxy. */
  isActive(): boolean {
    return this.state.mode !== 'off'
  }

  /**
   * Returns the base URLs the agent runtimes should use, or null when
   * replay is not active. The shape mirrors what each provider expects
   * via env (OPENAI_BASE_URL / ANTHROPIC_BASE_URL).
   */
  getBaseUrls(): { openai: string; anthropic: string } | null {
    const url = this.proxy?.getUrl()
    if (!url || !this.isActive()) return null
    return {
      openai: `${url}/openai/v1`,
      anthropic: `${url}/anthropic`,
    }
  }

  onStateChanged(listener: ReplayStateListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /**
   * Runtime adapters call this to register a "drop your caches"
   * callback. We invoke every callback before activate() returns and
   * before stop() returns so the next subprocess spawn picks up the
   * new replay base URLs (or returns to talking to the real upstream
   * after stop).
   */
  registerResetHook(hook: ReplayRuntimeReset): () => void {
    this.resetHooks.add(hook)
    return () => this.resetHooks.delete(hook)
  }

  private async runResetHooks(): Promise<void> {
    for (const hook of [...this.resetHooks]) {
      try {
        await hook()
      } catch (err) {
        console.warn(`${LOG} reset hook failed:`, err)
      }
    }
  }

  activate(req: ReplayActivateRequest): Promise<ReplayActivateResponse> {
    const request = { ...req }
    return this.transition(() => this.activateNow(request))
  }

  private async activateNow(req: ReplayActivateRequest): Promise<ReplayActivateResponse> {
    try {
      let manifest: ReplayManifest
      if (req.mode === 'replay') {
        if (!this.store.hasScenario(req.scenario)) {
          return {
            ok: false,
            status: this.getStatus(),
            error: `Scenario "${req.scenario}" not found at ${this.store.scenarioDir(req.scenario)}.`,
          }
        }
        const saved = this.store.loadManifest(req.scenario)
        if (!saved) {
          return {
            ok: false,
            status: this.getStatus(),
            error: `Failed to load manifest for "${req.scenario}".`,
          }
        }
        manifest = saved
      } else {
        this.store.ensureScenarioDir(req.scenario)
        manifest = this.store.loadManifest(req.scenario) ?? {
          version: 1,
          scenario: req.scenario,
          metadata: {},
          entries: [],
        }
      }
      // First-use import/listen can yield. Serialize activation and stop, and
      // leave the previous advertised state intact if loading/listening fails.
      const proxy = await this.getProxy()
      await proxy.ensureStarted()
      this.state.manifest = manifest
      this.state.mode = req.mode
      this.state.scenario = req.scenario
      this.state.rapid = req.rapid ?? false
      this.state.stats = { recorded: 0, replayed: 0, unmatched: 0, passthrough: 0 }
      await this.runResetHooks()
      this.notify()
      return { ok: true, status: this.getStatus() }
    } catch (err) {
      console.warn(`${LOG} activate failed:`, err)
      return {
        ok: false,
        status: this.getStatus(),
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  stop(): Promise<ReplayStatus> {
    return this.transition(() => this.stopNow())
  }

  private async stopNow(): Promise<ReplayStatus> {
    if (this.state.mode === 'record' && this.state.manifest) {
      try {
        this.store.saveManifest(this.state.manifest)
      } catch (err) {
        console.warn(`${LOG} failed to persist manifest on stop:`, err)
      }
    }
    this.state.mode = 'off'
    this.state.scenario = null
    this.state.manifest = null
    this.state.rapid = false
    await this.proxy?.stop()
    await this.runResetHooks()
    this.notify()
    return this.getStatus()
  }

  listScenarios(): ReplayScenarioInfo[] {
    return this.store.listScenarios()
  }

  openFixturesFolder(): void {
    const root = this.store.getRoot()
    if (!existsSync(root)) {
      mkdirSync(root, { recursive: true })
    }
    void shell.openPath(root)
  }

  private bumpStats(delta: Partial<ReplayStats>): void {
    if (delta.recorded) this.state.stats.recorded += delta.recorded
    if (delta.replayed) this.state.stats.replayed += delta.replayed
    if (delta.unmatched) this.state.stats.unmatched += delta.unmatched
    if (delta.passthrough) this.state.stats.passthrough += delta.passthrough
    this.notify()
  }

  private notify(): void {
    const status = this.getStatus()
    for (const listener of this.listeners) {
      try {
        listener(status)
      } catch (err) {
        console.warn(`${LOG} listener error:`, err)
      }
    }
  }
}

let singleton: ReplayController | null = null

export function getReplayController(): ReplayController {
  if (!singleton) singleton = new ReplayController()
  return singleton
}

/**
 * Reads CI / Playwright-style env vars and applies them after the app
 * is ready. CI sets:
 *
 *   BROWSER_SHELL_REPLAY_MODE=replay|record
 *   BROWSER_SHELL_REPLAY_SCENARIO=<name>
 *   BROWSER_SHELL_REPLAY_RAPID=1|0   (optional, default 0)
 */
export async function applyReplayEnvAtStartup(): Promise<void> {
  const mode = process.env.BROWSER_SHELL_REPLAY_MODE
  const scenario = process.env.BROWSER_SHELL_REPLAY_SCENARIO
  if (!mode || mode === 'off') return
  if (!scenario) {
    console.warn(`${LOG} BROWSER_SHELL_REPLAY_MODE=${mode} but no BROWSER_SHELL_REPLAY_SCENARIO; ignoring`)
    return
  }
  if (mode !== 'replay' && mode !== 'record') {
    console.warn(`${LOG} unknown BROWSER_SHELL_REPLAY_MODE=${mode}; ignoring`)
    return
  }
  const rapid = process.env.BROWSER_SHELL_REPLAY_RAPID === '1'
  const result = await getReplayController().activate({ mode, scenario, rapid })
  if (!result.ok) {
    console.warn(`${LOG} failed to activate from env: ${result.error}`)
  } else {
    console.warn(`${LOG} activated mode=${mode} scenario=${scenario} rapid=${rapid} url=${result.status.proxyUrl}`)
  }
}

export function registerReplayIpc(): void {
  const controller = getReplayController()

  ipcMain.handle(REPLAY_GET_STATUS_CHANNEL, () => controller.getStatus())

  ipcMain.handle(
    REPLAY_ACTIVATE_REPLAY_CHANNEL,
    (_event, req: ReplayActivateRequest) => controller.activate(req),
  )

  ipcMain.handle(
    REPLAY_START_RECORDING_CHANNEL,
    async (_event, req: ReplayActivateRequest) => controller.activate({ ...req, mode: 'record' }),
  )

  ipcMain.handle(REPLAY_STOP_CHANNEL, () => controller.stop())

  ipcMain.handle(REPLAY_LIST_SCENARIOS_CHANNEL, () => controller.listScenarios())

  ipcMain.handle(REPLAY_OPEN_FIXTURES_FOLDER_CHANNEL, () => {
    controller.openFixturesFolder()
    return { ok: true }
  })

  controller.onStateChanged((status) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send(REPLAY_STATUS_CHANGED_EVENT, status)
      }
    }
  })
}

export async function promptScenarioName(defaultName?: string): Promise<string | null> {
  // Electron has no built-in text input dialog; the dev menu uses a
  // simple message-box "Choose…" flow that lists existing scenarios
  // and asks for confirmation. Free-form names are typed via a hidden
  // BrowserWindow that hosts an HTML prompt — kept minimal so this
  // does not look like a parallel chat surface.
  const controller = getReplayController()
  const list = controller.listScenarios()
  if (list.length === 0 && !defaultName) return null

  const defaultLabel = defaultName ?? `recording-${new Date().toISOString().replace(/[:.]/g, '-')}`
  const buttons = [...list.map((info) => info.name), `New: ${defaultLabel}`, 'Cancel']
  const { response } = await dialog.showMessageBox({
    type: 'question',
    message: 'Replay scenarios',
    detail: 'Select an existing scenario or create a new one.',
    buttons,
    defaultId: 0,
    cancelId: buttons.length - 1,
  })
  if (response === buttons.length - 1) return null
  if (response === buttons.length - 2) return defaultLabel
  return list[response]?.name ?? null
}

function resolveFixturesRoot(): string {
  const fromEnv = process.env.BROWSER_SHELL_REPLAY_DIR
  if (fromEnv) return fromEnv
  const userData = app?.getPath ? app.getPath('userData') : process.cwd()
  return join(userData, 'replay-fixtures')
}
