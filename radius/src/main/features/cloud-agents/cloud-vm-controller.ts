import { getCloudExecutionBridge } from './cloud-execution-bridge'
import { setLoadedCloudVmController } from './cloud-vm-runtime-state'
import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { homedir, hostname } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { app, BrowserWindow, ipcMain, net, webContents as allWebContents, type WebContents } from 'electron'

import { claudeOtherMacsSignIn } from '@main/features/settings/claude-other-macs-sign-in'
import { setTabSwitcherCloudVmKeyboardCapture } from '@main/features/tabs/tab-switcher'
import { setApplicationMenuAcceleratorsSuspended } from '@main/lib/application-menu'
import { getRadiusBrowserBuildMetadata } from '@main/lib/build-metadata'
import { setCloudVmKeyboardCapture } from '@main/lib/browser-shortcuts'
import { claudeSessionRuntime } from '@main/lib/claude-code/session-runtime'
import { getClaudeCodeSessionStore } from '@main/lib/claude-code/session-map'
import { lookupMovedLocalCwdForChat } from '@main/lib/chat/chat-cwd'
import type { CloudEnvironmentMaterializedBundle } from '@inspector/contracts/cloud-agents'
import { createCloudAgentsClient, cloudAgentsBaseUrl, type CloudAgentsClient } from '@main/lib/cloud-agents/client'
import {
  bindAndSyncCloudEnvToVm,
  getCloudEnvStatus,
  prepareCloudEnvReview,
  REMOTE_WRITE_ENV_BUNDLE_SCRIPT,
  saveCloudEnvReview,
} from '@main/lib/cloud-agents/cloud-env-service'
import { backfillRemoteClaudeCredentialIfMissing } from '@main/lib/cloud-agents/credential-sync'
import { CloudSyncCoordinator } from '@main/lib/cloud-agents/sync-coordinator'
import { setInitialCodexLocation } from '@main/lib/codex/thread-map'
import {
  CLOUD_VM_TARGET_PREFIX,
  claudeProjectFolder,
  listRemoteHosts,
  parseCloudVmTarget,
  registerCloudHostBridge,
  runScript,
  type EnsureCloudHostOptions,
  type RemoteHost,
  type ScriptChildHandle,
} from '@main/lib/remote-macs/host'
import {
  createCloudRelayHostTransport,
  type MinimalWebSocketClient,
  type RemoteHostTransport,
  type WebRtcSignalingSession,
} from '@main/lib/remote-macs/transport'
import { getWorkOSAuthAccessToken, signInToWorkOSAuth } from '@main/lib/workos-auth'
import {
  CLOUD_ENV_BIND_VM_CHANNEL,
  CLOUD_ENV_GET_STATUS_CHANNEL,
  CLOUD_ENV_PREPARE_REVIEW_CHANNEL,
  CLOUD_ENV_SAVE_REVIEW_CHANNEL,
  CLOUD_VM_ATTACH_CONVERSATION_CHANNEL,
  CLOUD_VM_CREATE_CHANNEL,
  CLOUD_VM_DELETE_CHANNEL,
  CLOUD_VM_DETACH_CONVERSATION_CHANNEL,
  CLOUD_VM_GET_MACHINE_CHANNEL,
  CLOUD_VM_GET_SESSION_CHANNEL,
  CLOUD_VM_GET_TURN_CHANNEL,
  CLOUD_VM_HEALTH_CHANNEL,
  CLOUD_VM_LAUNCH_RADIUS_CHANNEL,
  CLOUD_VM_LIST_CHANNEL,
  CLOUD_VM_LIST_MACHINES_CHANNEL,
  CLOUD_VM_MACHINE_CHANGED_EVENT,
  CLOUD_VM_SESSION_CHANGED_EVENT,
  CLOUD_VM_SET_INITIAL_MACHINE_CHANNEL,
  CLOUD_VM_SET_KEYBOARD_CAPTURE_CHANNEL,
  CLOUD_VM_STOP_CHANNEL,
  CLOUD_VM_WAKE_CHANNEL,
  CLOUD_VM_WEBRTC_CLOSE_CHANNEL,
  CLOUD_VM_WEBRTC_ICE_EVENT,
  CLOUD_VM_WEBRTC_ICE_SEND_CHANNEL,
  CLOUD_VM_WEBRTC_OFFER_CHANNEL,
  type CloudEnvBindVmRequest,
  type CloudEnvBindVmResult,
  type CloudEnvReviewDraft,
  type CloudEnvSaveRequest,
  type CloudEnvSaveResult,
  type CloudEnvStatusSummary,
  type CloudMachineOption,
  type CloudMachinesSnapshot,
  type CloudVmHealthResult,
  type CloudVmIceServer,
  type CloudVmSummary,
  type CloudVmTurnCredentialsResult,
  type CloudVmViewerSession,
  type CloudVmWebRtcOfferResult,
  type ConversationMachineState,
} from '@shared/cloud-agents/viewer-contracts'

export const DEFAULT_CLOUD_AGENTS_URL = 'https://cloud-agents.radiusbrowser.com'

function resolveControlPlaneBaseUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  return cloudAgentsBaseUrl(env, {
    isPackaged: app.isPackaged,
    releaseChannel: getRadiusBrowserBuildMetadata().releaseChannel,
  })
}

function deriveRelayWsUrl(controlPlaneUrl: string, env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.RADIUS_CLOUD_RELAY_WS_URL?.trim()
  if (explicit) return explicit.replace(/\/$/, '')
  return controlPlaneUrl
    .replace(/^https:\/\/cloud-agents-stg\./, 'wss://relay-stg.')
    .replace(/^https:\/\/cloud-agents\./, 'wss://relay.')
    .replace(/^https:/, 'wss:')
    .replace(/^http:/, 'ws:')
    .replace(/\/$/, '')
}

async function resolveAccessToken(env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  if (!app.isPackaged) {
    const tokenFile = env.RADIUS_CLOUD_VM_ACCESS_TOKEN_FILE?.trim()
    if (tokenFile) {
      try {
        const raw = readFileSync(tokenFile, 'utf8').trim()
        if (raw) return raw
      } catch {
        // Fall through to WorkOS auth store.
      }
    }
  }
  return await getWorkOSAuthAccessToken()
}

type WsCtor = new (url: string, opts: { headers: Record<string, string> }) => {
  send(data: string): void
  close(): void
  on(event: string, listener: (...args: unknown[]) => void): void
}

async function connectNodeWebSocket(url: string, headers: Record<string, string>): Promise<MinimalWebSocketClient> {
  const mod = (await import('ws')) as { WebSocket?: WsCtor; default?: WsCtor }
  const Ws = mod.WebSocket ?? mod.default
  if (!Ws) throw new Error('ws WebSocket unavailable')
  const ws = new Ws(url, { headers })
  return {
    send: (data) => ws.send(data),
    close: () => ws.close(),
    onOpen: (h) => ws.on('open', h),
    onMessage: (h) => ws.on('message', (buf) => h(String(buf))),
    onClose: (h) => ws.on('close', h),
    onError: (h) => ws.on('error', (err) => h(err instanceof Error ? err : new Error(String(err)))),
  }
}

function broadcastEvent(channel: string, payload: unknown): void {
  for (const wc of allWebContents.getAllWebContents()) {
    if (!wc.isDestroyed()) {
      wc.send(channel, payload)
    }
  }
}

/** Decodes JWT `sub` claim locally (for cache invalidation across account switches). */
function extractJwtSubject(token: string): string | null {
  try {
    const parts = token.split('.')
    if (parts.length !== 3 || !parts[1]) return null
    const parsed = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { sub?: unknown }
    return typeof parsed.sub === 'string' && parsed.sub.length > 0 ? parsed.sub : null
  } catch {
    return null
  }
}

/**
 * Stable, immutable agent-facing host name for a Cloud Mac that never shifts
 * when sibling VMs are added or deleted.
 */
function stableCloudVmHostName(vm: Pick<CloudVmSummary, 'id' | 'name'>): string {
  return `${vm.name} (${vm.id.slice(-4)})`
}

/**
 * Clean human-readable display name for UI menus and project labels: uses
 * `vm.name` (`Cloud Mac`, `Cloud Mac 2`, …) directly when unique among active
 * VMs, and appends `(<last 4>)` only if two active VMs share the same name.
 */
function formatCloudVmDisplayName(
  vm: Pick<CloudVmSummary, 'id' | 'name'>,
  activeVms: ReadonlyArray<Pick<CloudVmSummary, 'id' | 'name'>>,
): string {
  const trimmed = vm.name.trim() || 'Cloud Mac'
  const lower = trimmed.toLowerCase()
  const duplicateCount = activeVms.filter((other) => (other.name.trim() || 'Cloud Mac').toLowerCase() === lower).length
  return duplicateCount > 1 ? `${trimmed} (${vm.id.slice(-4)})` : trimmed
}


class CloudVmController {
  private client: CloudAgentsClient | null = null
  private relayWsUrl: string | null = null
  private lastAccountSub: string | null = null
  private cachedVms: CloudVmSummary[] = []
  private readonly transports = new Map<string, RemoteHostTransport>()
  private readonly rtcSessions = new Map<string, { vmId: string; rtc: WebRtcSignalingSession }>()
  private readonly conversationSessions = new Map<string, CloudVmViewerSession>()
  private readonly conversationMachines = new Map<string, ConversationMachineState>()
  private pendingEnsureReusableCloudHost: Promise<RemoteHost> | null = null
  private pendingClaudeCredentialSync: Promise<void> | null = null
  private readonly keyboardCapturedWebContents = new Map<number, () => void>()
  private syncCoordinator: CloudSyncCoordinator | null = null
  private peerMeshConnectPromise: Promise<void> | null = null
  private serverEnabled: boolean | null = null

  isEnabled(): boolean {
    return resolveControlPlaneBaseUrl() !== null
  }

  /**
   * True when Cloud Macs are enabled for this build AND the control plane has not
   * reported `enabled: false` for the signed-in account.
   */
  isAccountEnabled(): boolean {
    return this.isEnabled() && this.serverEnabled !== false
  }

  /**
   * True only when automatic cloud memory/transcript sync and the peer mesh should
   * engage for local chats: either the user explicitly opted in via env or already
   * has an active/stopped Cloud Mac on their account (never uploads local chats for
   * users who have never created a Cloud Mac).
   */
  private isCloudSyncOptedIn(): boolean {
    if (!this.isAccountEnabled()) return false
    if (process.env.RADIUS_CLOUD_AGENTS_ENABLED === '1' || Boolean(process.env.RADIUS_CLOUD_AGENTS_URL?.trim())) {
      return true
    }
    return this.getCachedCloudHosts().length > 0
  }

  private clearAccountState(): void {
    this.cachedVms = []
    this.serverEnabled = null
    this.client = null
    this.relayWsUrl = null
    this.lastAccountSub = null
    this.pendingEnsureReusableCloudHost = null
    this.pendingClaudeCredentialSync = null
    this.peerMeshConnectPromise = null
    this.syncCoordinator?.close()
    this.syncCoordinator = null
    for (const transport of this.transports.values()) transport.close()
    this.transports.clear()
    for (const entry of this.rtcSessions.values()) entry.rtc.close()
    this.rtcSessions.clear()
    for (const [conversationId] of [...this.conversationSessions.entries()]) {
      this.detachConversation(conversationId)
    }
  }


  cloudHostCommand(vmId: string, commandLine: string): { program: string; args: string[] } {
    return getCloudExecutionBridge().cloudHostCommand(vmId, commandLine)
  }

  getStdioBridgeInfo(): { socketPath: string; tokenPath: string; launcherPath: string } | null {
    if (!this.isEnabled()) return null
    return getCloudExecutionBridge().getStdioBridgeInfo()
  }

  getCachedVms(): CloudVmSummary[] {
    return this.cachedVms
  }

  nextCloudMacName(): string {
    const activeNames = new Set(
      this.cachedVms
        .filter((vm) => vm.state !== 'pruned' && vm.state !== 'deleting' && vm.state !== 'creating_failed')
        .map((vm) => vm.name),
    )
    if (!activeNames.has('Cloud Mac')) return 'Cloud Mac'
    for (let i = 2; i < 100; i++) {
      const candidate = `Cloud Mac ${i}`
      if (!activeNames.has(candidate)) return candidate
    }
    return `Cloud Mac ${randomBytes(2).toString('hex')}`
  }

  getCachedCloudHosts(): RemoteHost[] {
    const active = this.cachedVms.filter(
      (vm) => vm.state !== 'pruned' && vm.state !== 'deleting' && vm.state !== 'creating_failed',
    )
    return active.map((vm) => ({
      name: stableCloudVmHostName(vm),
      displayName: formatCloudVmDisplayName(vm, active),
      target: `${CLOUD_VM_TARGET_PREFIX}${vm.id}`,
      cloudVmId: vm.id,
      cloudVmState: vm.state,
    }))
  }

  spawnCloudScript(vmId: string, script: string, name: string, args: readonly string[]): ScriptChildHandle {
    return getCloudExecutionBridge().spawnCloudScript(vmId, script, name, args)
  }

  getTransportForBridge(vmId: string): Promise<RemoteHostTransport> {
    return this.getTransport(vmId)
  }

  private ensureClient(): { client: CloudAgentsClient; baseUrl: string } {
    const baseUrl = resolveControlPlaneBaseUrl()
    if (!baseUrl) {
      throw new Error('Cloud VMs are not configured (set RADIUS_CLOUD_AGENTS_URL or RADIUS_CLOUD_AGENTS_ENABLED=1).')
    }
    if (!this.client) {
      this.client = createCloudAgentsClient({
        baseUrl,
        getWorkOSAccessToken: () => resolveAccessToken(),
        onStepUpAuthRequired: async (signal) => {
          const res = await signInToWorkOSAuth({}, { surface: 'settings', signal })
          return Boolean(res.success && !res.pendingExternalBrowser)
        },
      })
    }
    return { client: this.client, baseUrl }
  }

  private async resolveRelayWs(): Promise<string> {
    if (this.relayWsUrl) return this.relayWsUrl
    const { client, baseUrl } = this.ensureClient()
    const explicit = process.env.RADIUS_CLOUD_RELAY_WS_URL?.trim()
    if (explicit) {
      this.relayWsUrl = explicit.replace(/\/$/, '')
      return this.relayWsUrl
    }
    try {
      const status = await client.status()
      if (status.relayWsUrl) {
        this.relayWsUrl = status.relayWsUrl.replace(/\/$/, '')
        return this.relayWsUrl
      }
    } catch {
      // Fall back to derived relay host.
    }
    this.relayWsUrl = deriveRelayWsUrl(baseUrl)
    return this.relayWsUrl
  }

  private async getTransport(vmId: string, name?: string): Promise<RemoteHostTransport> {
    const existing = this.transports.get(vmId)
    if (existing) return existing
    const { client } = this.ensureClient()
    const relayWsUrl = await this.resolveRelayWs()
    const transport = createCloudRelayHostTransport({
      vmId,
      name: name ?? vmId,
      relayWsUrl,
      getWorkOSAccessToken: () => resolveAccessToken(),
      controlPlaneClient: {
        wakeCloudVm: async (id) => {
          if (!app.isPackaged && process.env.RADIUS_CLOUD_VM_SKIP_WAKE === '1') {
            return { version: 1, egressBaseUrl: '', relayWsUrl, devices: [], machines: [], credentials: [], vms: [], audit: [] }
          }
          return await client.wakeCloudVm(id)
        },
      },
      connectWebSocket: (url, headers) => {
        // Synchronous wrapper around async ws import so createCloudRelayHostTransport gets a live handle immediately.
        let inner: MinimalWebSocketClient | null = null
        let closedBeforeOpen = false
        const pendingSends: string[] = []
        const openHandlers: Array<() => void> = []
        const msgHandlers: Array<(d: string) => void> = []
        const closeHandlers: Array<() => void> = []
        const errHandlers: Array<(e: Error) => void> = []
        void connectNodeWebSocket(url, headers).then(
          (sock) => {
            if (closedBeforeOpen) {
              sock.close()
              return
            }
            inner = sock
            for (const h of openHandlers) sock.onOpen(h)
            for (const h of msgHandlers) sock.onMessage(h)
            for (const h of closeHandlers) sock.onClose(h)
            for (const h of errHandlers) sock.onError(h)
            while (pendingSends.length > 0) {
              const queued = pendingSends.shift()
              if (queued !== undefined) sock.send(queued)
            }
          },
          (err) => {
            const e = err instanceof Error ? err : new Error(String(err))
            for (const h of errHandlers) h(e)
            for (const h of closeHandlers) h()
          },
        )
        return {
          send: (data) => {
            if (inner) inner.send(data)
            else pendingSends.push(data)
          },
          close: () => {
            closedBeforeOpen = true
            inner?.close()
          },
          onOpen: (h) => {
            if (inner) inner.onOpen(h)
            else openHandlers.push(h)
          },
          onMessage: (h) => {
            if (inner) inner.onMessage(h)
            else msgHandlers.push(h)
          },
          onClose: (h) => {
            if (inner) inner.onClose(h)
            else closeHandlers.push(h)
          },
          onError: (h) => {
            if (inner) inner.onError(h)
            else errHandlers.push(h)
          },
        }
      },
    })
    this.transports.set(vmId, transport)
    return transport
  }

  async listVms(): Promise<CloudVmSummary[]> {
    const baseUrl = resolveControlPlaneBaseUrl()
    if (!baseUrl) {
      this.clearAccountState()
      return []
    }
    const token = await resolveAccessToken()
    if (!token) {
      this.clearAccountState()
      return []
    }
    const sub = extractJwtSubject(token)
    if (this.lastAccountSub && sub && this.lastAccountSub !== sub) {
      this.clearAccountState()
    }
    this.lastAccountSub = sub
    const { client } = this.ensureClient()
    const status = await client.status()
    this.serverEnabled = status.enabled !== false
    if (status.relayWsUrl) this.relayWsUrl = status.relayWsUrl.replace(/\/$/, '')
    this.cachedVms = this.serverEnabled
      ? status.vms.map((v) => ({
          id: v.id,
          name: v.name,
          state: v.state,
          identityTier: v.identityTier,
          gceZone: v.gceZone,
          createdAt: v.createdAt,
          lastActiveAt: v.lastActiveAt,
        }))
      : []
    return this.cachedVms
  }

  async listMachines(): Promise<CloudMachinesSnapshot> {
    const vms = await this.listVms().catch(() => this.cachedVms)
    const enabled = this.isAccountEnabled()
    const otherMacs: CloudMachineOption[] = listRemoteHosts()
      .filter((host) => !host.cloudVmId && !parseCloudVmTarget(host.target))
      .map((host) => ({
        kind: 'other-mac' as const,
        name: host.name,
        target: host.target,
      }))
    const activeCloud = enabled
      ? vms.filter(
          (vm) => vm.state !== 'pruned' && vm.state !== 'deleting' && vm.state !== 'creating_failed',
        )
      : []
    const cloudMacs: CloudMachineOption[] = activeCloud.map((vm) => ({
      kind: 'cloud-mac' as const,
      name: formatCloudVmDisplayName(vm, activeCloud),
      target: `${CLOUD_VM_TARGET_PREFIX}${vm.id}`,
      vmId: vm.id,
      state: vm.state,
    }))
    return {
      enabled,
      machines: [...otherMacs, ...cloudMacs],
    }
  }

  async createVm(input: { name: string; identityTier?: 'agent_only' | 'subset' | 'full' }): Promise<CloudVmSummary | null> {
    const { client } = this.ensureClient()
    const res = await client.createCloudVm({
      name: input.name,
      identityTier: input.identityTier ?? 'agent_only',
    })
    this.cachedVms = res.vms.map((v) => ({
      id: v.id,
      name: v.name,
      state: v.state,
      identityTier: v.identityTier,
      gceZone: v.gceZone,
      createdAt: v.createdAt,
      lastActiveAt: v.lastActiveAt,
    }))
    const vm = res.vm
    if (!vm) return null
    return {
      id: vm.id,
      name: vm.name,
      state: vm.state,
      identityTier: vm.identityTier,
      gceZone: vm.gceZone,
      createdAt: vm.createdAt,
      lastActiveAt: vm.lastActiveAt,
    }
  }

  async wakeVm(vmId: string): Promise<void> {
    const { client } = this.ensureClient()
    const res = await client.wakeCloudVm(vmId)
    this.cachedVms = res.vms.map((v) => ({
      id: v.id,
      name: v.name,
      state: v.state,
      identityTier: v.identityTier,
      gceZone: v.gceZone,
      createdAt: v.createdAt,
      lastActiveAt: v.lastActiveAt,
    }))
  }

  async stopVm(vmId: string): Promise<void> {
    const { client } = this.ensureClient()
    this.transports.get(vmId)?.close()
    this.transports.delete(vmId)
    const res = await client.stopCloudVm(vmId)
    this.cachedVms = res.vms.map((v) => ({
      id: v.id,
      name: v.name,
      state: v.state,
      identityTier: v.identityTier,
      gceZone: v.gceZone,
      createdAt: v.createdAt,
      lastActiveAt: v.lastActiveAt,
    }))
  }

  async deleteVm(vmId: string): Promise<void> {
    const { client } = this.ensureClient()
    this.transports.get(vmId)?.close()
    this.transports.delete(vmId)
    const res = await client.deleteCloudVm(vmId)
    this.cachedVms = res.vms.map((v) => ({
      id: v.id,
      name: v.name,
      state: v.state,
      identityTier: v.identityTier,
      gceZone: v.gceZone,
      createdAt: v.createdAt,
      lastActiveAt: v.lastActiveAt,
    }))
  }

  async getHealth(vmId: string): Promise<CloudVmHealthResult> {
    try {
      const transport = await this.getTransport(vmId)
      if (!transport.health) {
        return { vmId, online: true, hasTokens: true, shellReady: true, desktopReady: true }
      }
      const info = await transport.health()
      return {
        vmId: info.vmId,
        online: true,
        hasTokens: info.hasTokens,
        shellReady: Boolean(info.shellReady ?? info.desktopReady),
        desktopReady: info.desktopReady,
      }
    } catch {
      return { vmId, online: false, hasTokens: false, shellReady: false, desktopReady: false }
    }
  }

  async getTurnCredentials(vmId: string): Promise<CloudVmTurnCredentialsResult> {
    const token = await resolveAccessToken()
    if (!token) throw new Error('WorkOS authentication required for Cloud VM TURN credentials.')
    const relayWsUrl = await this.resolveRelayWs()
    const relayHttp = relayWsUrl.replace(/^wss:/, 'https:').replace(/^ws:/, 'http:')
    const res = await fetch(`${relayHttp}/v1/relay/turn-credentials?vmId=${encodeURIComponent(vmId)}`, {
      method: 'GET',
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) throw new Error(`TURN credentials request failed (${res.status})`)
    const data = (await res.json()) as { iceServers?: CloudVmIceServer[] }
    return { vmId, iceServers: Array.isArray(data.iceServers) ? data.iceServers : [] }
  }

  async openWebRtcOffer(input: { vmId: string; sdp: string }): Promise<CloudVmWebRtcOfferResult> {
    const transport = await this.getTransport(input.vmId)
    const turn = await this.getTurnCredentials(input.vmId).catch(() => ({ vmId: input.vmId, iceServers: [] as CloudVmIceServer[] }))
    const openSignaling = transport.openWebRtcSignaling
    if (!openSignaling) throw new Error('Cloud VM transport does not support WebRTC signaling.')
    const rtc = await openSignaling()
    const sessionId = randomUUID()
    this.rtcSessions.set(sessionId, { vmId: input.vmId, rtc })
    rtc.onIceCandidate((candidate) => {
      broadcastEvent(CLOUD_VM_WEBRTC_ICE_EVENT, {
        vmId: input.vmId,
        sessionId,
        candidate,
      })
    })
    try {
      const answer = await rtc.sendOffer(input.sdp, 25_000)
      return {
        sessionId,
        sdp: answer.sdp,
        iceServers: turn.iceServers,
      }
    } catch (error) {
      this.rtcSessions.delete(sessionId)
      rtc.close()
      throw error
    }
  }

  sendWebRtcIce(input: { sessionId: string; candidate: Record<string, unknown> }): void {
    const entry = this.rtcSessions.get(input.sessionId)
    entry?.rtc.sendIceCandidate(input.candidate)
  }

  closeWebRtcSession(sessionId: string): void {
    const entry = this.rtcSessions.get(sessionId)
    if (!entry) return
    this.rtcSessions.delete(sessionId)
    entry.rtc.close()
  }

  async launchGuestRadius(vmId: string): Promise<boolean> {
    const transport = await this.getTransport(vmId)
    if (!transport.launchRadius) {
      throw new Error('Cloud VM transport does not support launch_radius RPC.')
    }
    return await transport.launchRadius()
  }

  getSession(conversationId: string): CloudVmViewerSession | null {
    const existing = this.conversationSessions.get(conversationId)
    if (existing) return existing
    if (!app.isPackaged) {
      const autoVmId = process.env.RADIUS_CLOUD_VM_AUTO_ATTACH_ID?.trim()
      if (autoVmId) {
        const session: CloudVmViewerSession = {
          conversationId,
          vmId: autoVmId,
          vmName: process.env.RADIUS_CLOUD_VM_AUTO_ATTACH_NAME?.trim() || 'Cloud Mac',
          state: 'live',
        }
        this.conversationSessions.set(conversationId, session)
        return session
      }
    }
    return null
  }

  attachConversation(input: { conversationId: string; vmId: string; vmName: string }): CloudVmViewerSession {
    const session: CloudVmViewerSession = {
      conversationId: input.conversationId,
      vmId: input.vmId,
      vmName: input.vmName,
      state: 'live',
    }
    this.conversationSessions.set(input.conversationId, session)
    broadcastEvent(CLOUD_VM_SESSION_CHANGED_EVENT, session)
    return session
  }

  private syncKeyboardCaptureState(): void {
    const active = this.keyboardCapturedWebContents.size > 0
    setCloudVmKeyboardCapture(active)
    setTabSwitcherCloudVmKeyboardCapture(active)
    setApplicationMenuAcceleratorsSuspended(active)
  }

  setKeyboardCapture(sender: WebContents, active: boolean): boolean {
    const senderId = sender.id
    if (!active || sender.isDestroyed()) {
      const cleanup = this.keyboardCapturedWebContents.get(senderId)
      if (cleanup) {
        this.keyboardCapturedWebContents.delete(senderId)
        cleanup()
      }
      this.syncKeyboardCaptureState()
      return false
    }
    if (this.keyboardCapturedWebContents.has(senderId)) {
      this.syncKeyboardCaptureState()
      return true
    }
    const ownerWindow = BrowserWindow.fromWebContents(sender)
    if (ownerWindow && !ownerWindow.isFocused()) {
      return false
    }
    const release = () => {
      const cleanup = this.keyboardCapturedWebContents.get(senderId)
      if (!cleanup) return
      this.keyboardCapturedWebContents.delete(senderId)
      cleanup()
      this.syncKeyboardCaptureState()
    }
    const onDestroyed = () => release()
    const onNavigate = () => release()
    const onWindowBlur = () => release()
    sender.once('destroyed', onDestroyed)
    sender.on('did-start-navigation', onNavigate)
    ownerWindow?.on('blur', onWindowBlur)
    this.keyboardCapturedWebContents.set(senderId, () => {
      if (!sender.isDestroyed()) {
        sender.removeListener('destroyed', onDestroyed)
        sender.removeListener('did-start-navigation', onNavigate)
      }
      if (ownerWindow && !ownerWindow.isDestroyed()) {
        ownerWindow.removeListener('blur', onWindowBlur)
      }
    })
    this.syncKeyboardCaptureState()
    return true
  }

  getConversationMachine(conversationId: string): ConversationMachineState {
    const existing = this.conversationMachines.get(conversationId)
    if (existing) return existing
    const viewer = this.getSession(conversationId)
    if (viewer) {
      return {
        conversationId,
        kind: 'cloud-mac',
        name: viewer.vmName,
        target: `${CLOUD_VM_TARGET_PREFIX}${viewer.vmId}`,
        vmId: viewer.vmId,
      }
    }
    const movedCwd = lookupMovedLocalCwdForChat(conversationId)
    return {
      conversationId,
      kind: 'local',
      name: 'This Mac',
      ...(movedCwd ? { cwd: movedCwd } : {}),
    }
  }

  updateConversationMachine(
    conversationId: string,
    host: RemoteHost | null,
    localCwd?: string | null,
  ): ConversationMachineState {
    const vmId = host?.cloudVmId ?? (host ? parseCloudVmTarget(host.target) : null)
    const displayName = host ? (host.displayName ?? host.name) : 'This Mac'
    const resolvedLocalCwd = !host
      ? (localCwd === undefined ? lookupMovedLocalCwdForChat(conversationId) : localCwd)
      : null
    const state: ConversationMachineState = !host
      ? { conversationId, kind: 'local', name: 'This Mac', ...(resolvedLocalCwd ? { cwd: resolvedLocalCwd } : {}) }
      : vmId
        ? { conversationId, kind: 'cloud-mac', name: displayName, target: host.target, vmId }
        : { conversationId, kind: 'other-mac', name: displayName, target: host.target }
    this.conversationMachines.set(conversationId, state)
    broadcastEvent(CLOUD_VM_MACHINE_CHANGED_EVENT, state)
    if (vmId && host) {
      this.attachConversation({ conversationId, vmId, vmName: displayName })
    } else {
      this.detachConversation(conversationId)
    }
    return state
  }

  private async waitUntilReady(vmId: string, timeoutMs = 180_000, pollIntervalMs = 2_000): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const health = await this.getHealth(vmId)
      // Unblock `switch_workspace` as soon as the guest shell (`sshd` or `xnu-broker`)
      // accepts commands rather than waiting extra seconds for Dock & Finder (`desktopReady`),
      // while `<CloudVmPip />` polls `desktopReady` independently in the background.
      if (health.online && (health.shellReady || health.desktopReady)) return
      const remaining = deadline - Date.now()
      if (remaining <= 0) break
      await new Promise((resolve) => setTimeout(resolve, Math.min(pollIntervalMs, remaining)))
    }
    throw new Error('Cloud Mac did not finish booting in time. Try again in a moment.')
  }

  private toRemoteHost(vm: Pick<CloudVmSummary, 'id' | 'name' | 'state'>): RemoteHost {
    const active = this.cachedVms.filter(
      (v) => v.state !== 'pruned' && v.state !== 'deleting' && v.state !== 'creating_failed',
    )
    return {
      name: stableCloudVmHostName(vm),
      displayName: formatCloudVmDisplayName(vm, active.length > 0 ? active : [vm]),
      target: `${CLOUD_VM_TARGET_PREFIX}${vm.id}`,
      cloudVmId: vm.id,
      cloudVmState: vm.state,
    }
  }

  private async ensureClaudeCredentialSynced(): Promise<void> {
    if (this.pendingClaudeCredentialSync) {
      await this.pendingClaudeCredentialSync
      return
    }
    const { client } = this.ensureClient()
    const run = (async () => {
      try {
        await claudeOtherMacsSignIn().runExclusiveCredentialSync(async (signal) => {
          await backfillRemoteClaudeCredentialIfMissing({ client, signal })
        })
      } catch (error) {
        if (!(error instanceof Error && error.name === 'AbortError')) {
          console.warn('[cloud-vm] Could not backfill local remote Claude token to Cloud Agents:', error)
        }
      }
    })()
    this.pendingClaudeCredentialSync = run
    try {
      await run
    } finally {
      if (this.pendingClaudeCredentialSync === run) {
        this.pendingClaudeCredentialSync = null
      }
    }
  }

  /**
   * Ensures a Cloud Mac exists, is awake, and has finished booting so remote
   * commands (`prepareHost`, `resolveFolderOnHost`, agent spawn) succeed immediately.
   */
  async ensureCloudHost(options: EnsureCloudHostOptions = {}): Promise<RemoteHost> {
    if (!this.isAccountEnabled()) {
      throw new Error('Cloud Macs are not enabled for this account.')
    }
    await this.ensureClaudeCredentialSynced()
    const isActive = (vm: CloudVmSummary): boolean =>
      vm.state !== 'pruned' && vm.state !== 'deleting' && vm.state !== 'creating_failed'

    if (options.vmId) {
      options.onProgress?.('Checking Cloud Mac')
      const fastHealth = await this.getHealth(options.vmId)
      if (fastHealth.online && (fastHealth.shellReady || fastHealth.desktopReady)) {
        const cached = this.cachedVms.find((v) => v.id === options.vmId)
        if (cached) return this.toRemoteHost({ ...cached, state: 'running' })
        const refreshed = await this.listVms()
        const match = refreshed.find((v) => v.id === options.vmId)
        if (match) return this.toRemoteHost({ ...match, state: 'running' })
        return {
          name: `Cloud Mac (${options.vmId.slice(-4)})`,
          target: `${CLOUD_VM_TARGET_PREFIX}${options.vmId}`,
          cloudVmId: options.vmId,
          cloudVmState: 'running',
        }
      }
      const vms = await this.listVms()
      const vm = vms.find((v) => v.id === options.vmId && isActive(v))
      if (!vm) {
        throw new Error(`Cloud Mac ${options.vmId} is no longer available.`)
      }
      if (vm.state === 'stopped') {
        options.onProgress?.('Waking Cloud Mac')
        await this.wakeVm(vm.id)
      }
      options.onProgress?.('Booting macOS')
      await this.waitUntilReady(vm.id)
      this.cachedVms = this.cachedVms.map((v) => (v.id === vm.id ? { ...v, state: 'running' } : v))
      return this.toRemoteHost({ ...vm, state: 'running' })
    }

    if (!options.createNew) {
      if (this.pendingEnsureReusableCloudHost) {
        options.onProgress?.('Booting Cloud Mac')
        return await this.pendingEnsureReusableCloudHost
      }
      const inFlight = (async (): Promise<RemoteHost> => {
        options.onProgress?.('Checking Cloud Macs')
        const vms = await this.listVms()
        const rank = (state: string): number => (state === 'running' ? 0 : state === 'starting' ? 1 : state === 'stopped' ? 2 : 3)
        const reusable = vms
          .filter(isActive)
          .sort((a, b) => rank(a.state) - rank(b.state))[0]
        if (reusable) {
          if (reusable.state === 'stopped') {
            options.onProgress?.('Waking Cloud Mac')
            await this.wakeVm(reusable.id)
          }
          options.onProgress?.('Booting macOS')
          await this.waitUntilReady(reusable.id)
          this.cachedVms = this.cachedVms.map((v) => (v.id === reusable.id ? { ...v, state: 'running' } : v))
          return this.toRemoteHost({ ...reusable, state: 'running' })
        }
        options.onProgress?.('Creating Cloud Mac')
        const created = await this.createVm({
          name: options.name?.trim() || this.nextCloudMacName(),
          identityTier: 'agent_only',
        })
        if (!created) {
          throw new Error('Could not create a new Cloud Mac.')
        }
        options.onProgress?.('Booting macOS')
        await this.waitUntilReady(created.id)
        this.cachedVms = this.cachedVms.map((v) => (v.id === created.id ? { ...v, state: 'running' } : v))
        return this.toRemoteHost({ ...created, state: 'running' })
      })()
      this.pendingEnsureReusableCloudHost = inFlight
      try {
        return await inFlight
      } finally {
        if (this.pendingEnsureReusableCloudHost === inFlight) {
          this.pendingEnsureReusableCloudHost = null
        }
      }
    }

    await this.listVms()
    options.onProgress?.('Creating Cloud Mac')
    const created = await this.createVm({
      name: options.name?.trim() || this.nextCloudMacName(),
      identityTier: 'agent_only',
    })
    if (!created) {
      throw new Error('Could not create a new Cloud Mac.')
    }
    options.onProgress?.('Booting macOS')
    await this.waitUntilReady(created.id)
    this.cachedVms = this.cachedVms.map((v) => (v.id === created.id ? { ...v, state: 'running' } : v))
    return this.toRemoteHost({ ...created, state: 'running' })
  }

  private async resolveRemoteHome(host: RemoteHost): Promise<string> {
    const res = await runScript(host, 'printf "%s" "$HOME"', [], { timeoutMs: 15_000 })
    const home = res.stdout.trim()
    if (res.status !== 0 || !home.startsWith('/')) {
      throw new Error(`Could not resolve home folder on ${host.name}.`)
    }
    return home
  }

  /**
   * Sets a fresh conversation's starting machine before its first turn runs:
   * resolves the remote Mac's absolute `$HOME`, updates both Claude Code and Codex
   * initial remote locations (keyed stably by `cloud:<vmId>` for Cloud Macs), and
   * attaches/detaches the Cloud Mac viewer.
   */
  async setInitialMachine(input: {
    conversationId: string
    kind: 'local' | 'other-mac' | 'cloud-mac'
    name?: string
    target?: string
    vmId?: string
  }): Promise<ConversationMachineState> {
    if (input.kind === 'local') {
      const accepted = await claudeSessionRuntime.run(value => {
        const claudeOk = value.setInitialRemoteLocation(input.conversationId, null)
        const codexOk = setInitialCodexLocation(input.conversationId, null)
        return claudeOk && codexOk
      })
      if (!accepted) {
        return this.getConversationMachine(input.conversationId)
      }
      return this.updateConversationMachine(input.conversationId, null)
    }
    if (input.kind === 'cloud-mac' && input.vmId) {
      await this.ensureClaudeCredentialSynced()
      const vm = this.cachedVms.find((v) => v.id === input.vmId)
      if (vm?.state === 'stopped') {
        await this.wakeVm(input.vmId)
      }
      if (!vm || vm.state !== 'running') {
        await this.waitUntilReady(input.vmId)
      }
      const uniqueHost = this.getCachedCloudHosts().find((h) => h.cloudVmId === input.vmId)
      const hostName = uniqueHost?.name ?? input.name ?? `Cloud Mac (${input.vmId.slice(-4)})`
      const hostTarget = `${CLOUD_VM_TARGET_PREFIX}${input.vmId}`
      const host: RemoteHost = {
        name: hostName,
        target: hostTarget,
        cloudVmId: input.vmId,
      }
      const remoteHome = await this.resolveRemoteHome(host)
      const accepted = await claudeSessionRuntime.run(value => {
        const claudeOk = value.setInitialRemoteLocation(input.conversationId, { host: hostTarget, cwd: remoteHome })
        const codexOk = setInitialCodexLocation(input.conversationId, hostTarget, remoteHome)
        if (!claudeOk || !codexOk) {
          if (claudeOk) value.setInitialRemoteLocation(input.conversationId, null)
          if (codexOk) setInitialCodexLocation(input.conversationId, null)
        }
        return claudeOk && codexOk
      })
      if (!accepted) {
        return this.getConversationMachine(input.conversationId)
      }
      return this.updateConversationMachine(input.conversationId, host)
    }
    if (input.kind === 'other-mac' && input.name && input.target) {
      const host: RemoteHost = {
        name: input.name,
        target: input.target,
      }
      const remoteHome = await this.resolveRemoteHome(host)
      const hostName = input.name
      const accepted = await claudeSessionRuntime.run(value => {
        const claudeOk = value.setInitialRemoteLocation(input.conversationId, { host: hostName, cwd: remoteHome })
        const codexOk = setInitialCodexLocation(input.conversationId, hostName, remoteHome)
        if (!claudeOk || !codexOk) {
          if (claudeOk) value.setInitialRemoteLocation(input.conversationId, null)
          if (codexOk) setInitialCodexLocation(input.conversationId, null)
        }
        return claudeOk && codexOk
      })
      if (!accepted) {
        return this.getConversationMachine(input.conversationId)
      }
      return this.updateConversationMachine(input.conversationId, host)
    }
    return this.getConversationMachine(input.conversationId)
  }

  private ensureSyncCoordinator(): CloudSyncCoordinator | null {
    if (!this.isEnabled()) return null
    if (!this.syncCoordinator) {
      const { client } = this.ensureClient()
      const cleanHost = hostname().replace(/\.local$/iu, '') || 'this-mac'
      this.syncCoordinator = new CloudSyncCoordinator({
        client,
        machineId: `home-${cleanHost.toLowerCase().replace(/[^a-z0-9-]/gu, '-')}`,
        machineName: cleanHost,
      })
      app.once('will-quit', () => {
        this.syncCoordinator?.close()
        this.syncCoordinator = null
      })
    }
    return this.syncCoordinator
  }

  async ensurePeerMeshConnected(): Promise<void> {
    if (!this.isCloudSyncOptedIn()) return
    const coordinator = this.ensureSyncCoordinator()
    if (!coordinator || coordinator.isPeerMeshConnected()) return
    if (this.peerMeshConnectPromise) return await this.peerMeshConnectPromise
    const promise = (async () => {
      const relayWsUrl = await this.resolveRelayWs()
      await coordinator.connectPeerMesh({
        relayWsUrl,
        getAccessToken: () => resolveAccessToken(),
        connectWebSocket: (url, headers) => {
          let inner: MinimalWebSocketClient | null = null
          let closedBeforeOpen = false
          const pendingSends: string[] = []
          const openHandlers: Array<() => void> = []
          const msgHandlers: Array<(data: string) => void> = []
          const closeHandlers: Array<() => void> = []
          const errHandlers: Array<(err: Error) => void> = []
          void connectNodeWebSocket(url, headers).then((ws) => {
            if (closedBeforeOpen) {
              ws.close()
              return
            }
            inner = ws
            for (const h of openHandlers) ws.onOpen(h)
            for (const h of msgHandlers) ws.onMessage(h)
            for (const h of closeHandlers) ws.onClose(h)
            for (const h of errHandlers) ws.onError(h)
            ws.onOpen(() => {
              for (const msg of pendingSends.splice(0)) ws.send(msg)
            })
          }).catch((err) => {
            const e = err instanceof Error ? err : new Error(String(err))
            for (const h of errHandlers) h(e)
          })
          return {
            send: (data) => { if (inner) inner.send(data); else pendingSends.push(data) },
            close: () => { closedBeforeOpen = true; inner?.close() },
            onOpen: (h) => { if (inner) inner.onOpen(h); else openHandlers.push(h) },
            onMessage: (h) => { if (inner) inner.onMessage(h); else msgHandlers.push(h) },
            onClose: (h) => { if (inner) inner.onClose(h); else closeHandlers.push(h) },
            onError: (h) => { if (inner) inner.onError(h); else errHandlers.push(h) },
          }
        },
      })
    })().finally(() => {
      this.peerMeshConnectPromise = null
    })
    this.peerMeshConnectPromise = promise
    await promise
  }

  async syncWorkspaceBeforeTurn(args: { cwd: string; claudeHome?: string }): Promise<void> {
    if (!this.isCloudSyncOptedIn()) return
    const coordinator = this.ensureSyncCoordinator()
    if (!coordinator) return
    void this.ensurePeerMeshConnected().catch(() => {})
    await coordinator.syncWorkspaceBeforeTurn(args)
  }

  async syncWorkspaceAfterTurn(args: {
    cwd: string
    claudeHome?: string
    sessionId: string
    slugName: string
    status: 'busy' | 'idle' | 'stopped' | 'completed'
    lastTurnSummary?: string | null
  }): Promise<void> {
    if (!this.isCloudSyncOptedIn()) return
    const coordinator = this.ensureSyncCoordinator()
    if (!coordinator) return
    await coordinator.syncWorkspaceAfterTurn(args)
  }

  async materializeSessionForResume(args: { sessionId: string; cwd: string; claudeHome?: string }): Promise<void> {
    if (!this.isEnabled()) return
    const claudeHome = args.claudeHome ?? join(homedir(), '.claude')
    const localPath = join(claudeHome, 'projects', claudeProjectFolder(args.cwd), `${args.sessionId}.jsonl`)
    const localExists = existsSync(localPath)
    // When the transcript already exists locally, only check for newer remote chunks
    // if the user is opted into cloud sync (avoiding any network call for local-only users).
    // When missing locally, allow recovery even after the user's last Cloud Mac was pruned.
    if (localExists && !this.isCloudSyncOptedIn()) return
    const coordinator = this.ensureSyncCoordinator()
    if (!coordinator) return
    await coordinator.materializeSessionForResume(args)
  }

  private resolveRemoteProjectPathForVm(
    vmId: string,
    conversationId?: string,
    explicitRemotePath?: string,
  ): string | undefined {
    const explicit = explicitRemotePath?.trim()
    if (explicit) return explicit
    if (!conversationId) return undefined
    // This is persisted harness metadata, not a reason to initialize the SDK.
    const loaded = claudeSessionRuntime.peek()
    const loc = loaded ? loaded.getRemoteLocation(conversationId) : getClaudeCodeSessionStore().getLocation(conversationId)
    if (!loc?.cwd) return undefined
    const targetPrefix = `${CLOUD_VM_TARGET_PREFIX}${vmId}`
    if (loc.host === targetPrefix || parseCloudVmTarget(loc.host) === vmId) {
      return loc.cwd
    }
    return undefined
  }

  private async writeEnvBundleToVm(
    vmId: string,
    _projectPath: string,
    bundle: CloudEnvironmentMaterializedBundle,
    remoteProjectPath?: string,
  ): Promise<boolean> {
    // Always invoke the remote writer even when `bundle.files` is empty so any
    // previously materialized `.env*` files whose variables were omitted get deleted.
    const child = this.spawnCloudScript(vmId, REMOTE_WRITE_ENV_BUNDLE_SCRIPT, 'cloud-env-write', [
      remoteProjectPath?.trim() ?? '',
    ])
    return await new Promise<boolean>((resolveWrite) => {
      let settled = false
      const finish = (ok: boolean) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolveWrite(ok)
      }
      const timer = setTimeout(() => {
        try { child.kill() } catch { /* ignore */ }
        finish(false)
      }, 20_000)
      child.once('error', () => finish(false))
      child.once('close', (code) => finish(code === 0))
      try {
        if (!child.stdin) {
          finish(false)
          return
        }
        child.stdin.write(JSON.stringify(bundle))
        child.stdin.end()
      } catch {
        finish(false)
      }
    })
  }

  private getEnvServiceDeps() {
    let client: CloudAgentsClient | null = null
    if (this.isEnabled()) {
      try {
        client = this.ensureClient().client
      } catch {
        client = null
      }
    }
    const metaEnv = (import.meta as { env?: Record<string, string | undefined> }).env
    const rawBackend = (metaEnv?.MAIN_VITE_INSPECTOR_API_BASE_URL ?? process.env.MAIN_VITE_INSPECTOR_API_BASE_URL)?.trim()
    const backendBaseUrl = rawBackend ? rawBackend.replace(/\/$/, '') : null
    return {
      client,
      getAccessToken: () => resolveAccessToken(),
      backendBaseUrl,
      fetchImpl: (input: RequestInfo | URL, init?: RequestInit) => net.fetch(input as string, init),
      writeEnvBundleToVm: (
        vmId: string,
        projectPath: string,
        bundle: CloudEnvironmentMaterializedBundle,
        remoteProjectPath?: string,
      ) => this.writeEnvBundleToVm(vmId, projectPath, bundle, remoteProjectPath),
    }
  }

  async getEnvironmentStatus(projectPath: string): Promise<CloudEnvStatusSummary> {
    if (typeof projectPath !== 'string' || !isAbsolute(projectPath)) {
      throw new Error('Invalid projectPath')
    }
    return await getCloudEnvStatus(projectPath, this.getEnvServiceDeps())
  }

  async prepareEnvironmentReview(projectPath: string): Promise<CloudEnvReviewDraft> {
    if (typeof projectPath !== 'string' || !isAbsolute(projectPath)) {
      throw new Error('Invalid projectPath')
    }
    return await prepareCloudEnvReview(projectPath, this.getEnvServiceDeps())
  }

  async saveEnvironmentReview(request: CloudEnvSaveRequest): Promise<CloudEnvSaveResult> {
    if (
      !request
      || typeof request !== 'object'
      || typeof request.projectPath !== 'string'
      || !isAbsolute(request.projectPath)
      || !Array.isArray(request.items)
    ) {
      throw new Error('Invalid CloudEnvSaveRequest')
    }
    const remoteProjectPath = request.vmId
      ? this.resolveRemoteProjectPathForVm(request.vmId, request.conversationId, request.remoteProjectPath)
      : request.remoteProjectPath
    return await saveCloudEnvReview(
      { ...request, ...(remoteProjectPath ? { remoteProjectPath } : {}) },
      this.getEnvServiceDeps(),
    )
  }

  async bindEnvironmentToVm(request: CloudEnvBindVmRequest): Promise<CloudEnvBindVmResult> {
    if (
      !request
      || typeof request !== 'object'
      || typeof request.projectPath !== 'string'
      || !isAbsolute(request.projectPath)
      || typeof request.vmId !== 'string'
      || !request.vmId.trim()
    ) {
      throw new Error('Invalid CloudEnvBindVmRequest')
    }
    const remoteProjectPath = this.resolveRemoteProjectPathForVm(
      request.vmId,
      request.conversationId,
      request.remoteProjectPath,
    )
    return await bindAndSyncCloudEnvToVm(
      { ...request, ...(remoteProjectPath ? { remoteProjectPath } : {}) },
      this.getEnvServiceDeps(),
    )
  }

  detachConversation(conversationId: string): void {
    const prev = this.conversationSessions.get(conversationId)
    this.conversationSessions.delete(conversationId)
    if (prev) {
      broadcastEvent(CLOUD_VM_SESSION_CHANGED_EVENT, { ...prev, state: 'offline' satisfies CloudVmViewerSession['state'] })
    }
  }
}

export const cloudVmController = new CloudVmController()
setLoadedCloudVmController(cloudVmController)

let registered = false

export function registerCloudVmHandlers(): void {
  if (registered) return
  registered = true

  registerCloudHostBridge({
    listCloudHosts: () => cloudVmController.getCachedCloudHosts(),
    isCloudMacsEnabled: () => cloudVmController.isAccountEnabled(),
    ensureCloudHost: (options) => cloudVmController.ensureCloudHost(options),
    spawnCloudScript: (vmId, script, name, args) => cloudVmController.spawnCloudScript(vmId, script, name, args),
    cloudHostCommand: (vmId, commandLine) => cloudVmController.cloudHostCommand(vmId, commandLine),
    onConversationHostChanged: (conversationId, host, localCwd) => {
      cloudVmController.updateConversationMachine(conversationId, host, localCwd)
    },
    syncWorkspaceBeforeTurn: (args) => cloudVmController.syncWorkspaceBeforeTurn(args),
    syncWorkspaceAfterTurn: (args) => cloudVmController.syncWorkspaceAfterTurn(args),
    materializeSessionForResume: (args) => cloudVmController.materializeSessionForResume(args),
  })

  // Best-effort warmup of cached Cloud Macs (and peer mesh only if the user already has Cloud Macs or opted in).
  if (cloudVmController.isEnabled()) {
    void cloudVmController.listVms().then(() => {
      void cloudVmController.ensurePeerMeshConnected().catch(() => {})
    }).catch(() => {})
  }

  registerCloudVmCommands(ipcMain)
}

export function registerCloudVmCommands(port: Pick<typeof ipcMain, 'handle'>): void {
  port.handle(CLOUD_VM_LIST_CHANNEL, async () => await cloudVmController.listVms())
  port.handle(CLOUD_VM_LIST_MACHINES_CHANNEL, async () => await cloudVmController.listMachines())
  port.handle(CLOUD_VM_CREATE_CHANNEL, async (_e, input: { name?: string; identityTier?: 'agent_only' | 'subset' | 'full' }) =>
    await cloudVmController.createVm({
      name: input.name?.trim() || cloudVmController.nextCloudMacName(),
      identityTier: input.identityTier,
    }),
  )
  port.handle(CLOUD_VM_WAKE_CHANNEL, async (_e, vmId: string) => { await cloudVmController.wakeVm(vmId); return true })
  port.handle(CLOUD_VM_STOP_CHANNEL, async (_e, vmId: string) => { await cloudVmController.stopVm(vmId); return true })
  port.handle(CLOUD_VM_DELETE_CHANNEL, async (_e, vmId: string) => { await cloudVmController.deleteVm(vmId); return true })
  port.handle(CLOUD_VM_HEALTH_CHANNEL, async (_e, vmId: string) => await cloudVmController.getHealth(vmId))
  port.handle(CLOUD_VM_GET_MACHINE_CHANNEL, (_e, conversationId: string) =>
    cloudVmController.getConversationMachine(conversationId),
  )
  port.handle(
    CLOUD_VM_SET_INITIAL_MACHINE_CHANNEL,
    async (
      _e,
      input: { conversationId: string; kind: 'local' | 'other-mac' | 'cloud-mac'; name?: string; target?: string; vmId?: string },
    ) => await cloudVmController.setInitialMachine(input),
  )
  port.handle(CLOUD_VM_GET_TURN_CHANNEL, async (_e, vmId: string) => await cloudVmController.getTurnCredentials(vmId))
  port.handle(CLOUD_VM_WEBRTC_OFFER_CHANNEL, async (_e, input: { vmId: string; sdp: string }) =>
    await cloudVmController.openWebRtcOffer(input),
  )
  port.handle(CLOUD_VM_WEBRTC_ICE_SEND_CHANNEL, (_e, input: { sessionId: string; candidate: Record<string, unknown> }) => {
    cloudVmController.sendWebRtcIce(input)
    return true
  })
  port.handle(CLOUD_VM_WEBRTC_CLOSE_CHANNEL, (_e, sessionId: string) => {
    cloudVmController.closeWebRtcSession(sessionId)
    return true
  })
  port.handle(CLOUD_VM_LAUNCH_RADIUS_CHANNEL, async (_e, vmId: string) => await cloudVmController.launchGuestRadius(vmId))
  port.handle(CLOUD_VM_GET_SESSION_CHANNEL, (_e, conversationId: string) => cloudVmController.getSession(conversationId))
  port.handle(CLOUD_VM_ATTACH_CONVERSATION_CHANNEL, (_e, input: { conversationId: string; vmId: string; vmName: string }) =>
    cloudVmController.attachConversation(input),
  )
  port.handle(CLOUD_VM_DETACH_CONVERSATION_CHANNEL, (_e, conversationId: string) => {
    cloudVmController.detachConversation(conversationId)
    return true
  })
  port.handle(CLOUD_VM_SET_KEYBOARD_CAPTURE_CHANNEL, (event, active: boolean) =>
    cloudVmController.setKeyboardCapture(event.sender, Boolean(active)),
  )
  port.handle(CLOUD_ENV_GET_STATUS_CHANNEL, async (_e, projectPath: string) =>
    await cloudVmController.getEnvironmentStatus(projectPath),
  )
  port.handle(CLOUD_ENV_PREPARE_REVIEW_CHANNEL, async (_e, projectPath: string) =>
    await cloudVmController.prepareEnvironmentReview(projectPath),
  )
  port.handle(CLOUD_ENV_SAVE_REVIEW_CHANNEL, async (_e, request: CloudEnvSaveRequest) =>
    await cloudVmController.saveEnvironmentReview(request),
  )
  port.handle(CLOUD_ENV_BIND_VM_CHANNEL, async (_e, request: CloudEnvBindVmRequest) =>
    await cloudVmController.bindEnvironmentToVm(request),
  )
}
