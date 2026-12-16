import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { hostname, homedir } from 'node:os'
import path from 'node:path'

import type {
  CloudPeerMessageRecord,
  CloudPeerPresence,
  RelayEnvelope,
} from '@inspector/contracts/cloud-agents'
import { claudeProjectFolder } from '@main/lib/remote-macs/host.ts'
import type { MinimalWebSocketClient } from '@main/lib/remote-macs/transport.ts'
import type { CloudAgentsClient } from './client.ts'
import { CloudMemorySyncEngine, type MemorySyncResult } from './memory-sync.ts'
import { NativePeerProjector, type OutboundProjectedPeerMessage } from './peer-projector.ts'
import { resolveMemoryProjectRoot, resolveProjectKey } from './project-key.ts'
import { CloudTranscriptSyncEngine } from './transcript-sync.ts'

export interface CloudSyncCoordinatorOptions {
  client: CloudAgentsClient
  machineId: string
  machineName?: string
  sessionsDir?: string
  socksDir?: string
  claudeHome?: string
  /** Bounded timeout for `/v1/relay/peer` WebSocket handshake (default `10_000` ms). */
  peerConnectTimeoutMs?: number
}

/**
 * Coordinates all three offline-tolerant Cloud Hub sync layers on a home Mac:
 * 1. Unified Cloud Memory (`CloudMemorySyncEngine` keyed by canonical `project_key`)
 * 2. Ephemeral-Safe Transcript Sync (`CloudTranscriptSyncEngine` append-only `.jsonl`)
 * 3. Native Cross-Machine Peer Projection (`NativePeerProjector` over `/v1/relay/peer`)
 */
export class CloudSyncCoordinator {
  private readonly memoryEngine: CloudMemorySyncEngine
  private readonly transcriptEngine: CloudTranscriptSyncEngine
  private readonly projector: NativePeerProjector
  private readonly machineId: string
  private readonly machineName: string
  private readonly sessionsDir: string
  private readonly claudeHome: string
  private readonly peerConnectTimeoutMs: number
  private peerSocket: MinimalWebSocketClient | null = null
  private pendingPeerSocket: MinimalWebSocketClient | null = null
  private abortPendingPeerConnect: ((err: Error) => void) | null = null
  private peerMeshConfig: {
    relayWsUrl: string
    getAccessToken: () => Promise<string | null>
    connectWebSocket: (url: string, headers: Record<string, string>) => MinimalWebSocketClient
  } | null = null
  private peerMeshConnectInFlight: Promise<void> | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private reconnectBackoffMs = 1_000
  private localSessionPollTimer: ReturnType<typeof setInterval> | null = null
  private lastAnnouncedFingerprint = ''
  private closed = false
  private pendingAcks = new Map<string, { resolve: (res: { status: 'delivered' | 'queued' | 'failed'; error?: string }) => void }>()
  private announcedSessions = new Map<string, CloudPeerPresence>()
  private memoryWatchTargets = new Map<string, { memoryDir: string; projectKey: string }>()

  constructor(private readonly options: CloudSyncCoordinatorOptions) {
    this.machineId = options.machineId
    this.machineName = options.machineName ?? hostname().replace(/\.local$/iu, '')
    this.claudeHome = options.claudeHome ?? path.join(homedir(), '.claude')
    this.sessionsDir = options.sessionsDir ?? path.join(this.claudeHome, 'sessions')
    this.peerConnectTimeoutMs = Math.max(1, options.peerConnectTimeoutMs ?? 10_000)
    this.memoryEngine = new CloudMemorySyncEngine({
      syncMemory: (req) => this.options.client.syncMemory(req),
    })
    this.transcriptEngine = new CloudTranscriptSyncEngine({
      appendTranscriptChunk: (req) => this.options.client.appendTranscriptChunk(req),
      fetchTranscriptChunks: (q) => this.options.client.fetchTranscriptChunks(q),
      listSessions: (q) => this.options.client.listSessions(q),
    })
    this.projector = new NativePeerProjector({
      sessionsDir: this.sessionsDir,
      socksDir: options.socksDir,
      onOutboundMessage: (msg) => this.handleOutboundPeerMessage(msg),
    })
  }

  private async handleOutboundPeerMessage(
    msg: OutboundProjectedPeerMessage,
  ): Promise<{ status: 'delivered' | 'queued' | 'failed'; error?: string }> {
    const senderSessionId = this.findLocalSessionIdBySocket(msg.fromAddress) ?? `mac-${this.machineId}`
    const senderName = `${this.machineName}/${senderSessionId.slice(0, 8)}`
    if (this.peerSocket) {
      const clientMsgId = msg.msgId
      const ackPromise = new Promise<{ status: 'delivered' | 'queued' | 'failed'; error?: string }>((resolve) => {
        const timer = setTimeout(() => {
          this.pendingAcks.delete(clientMsgId)
          resolve({ status: 'queued' })
        }, 5_000)
        timer.unref?.()
        this.pendingAcks.set(clientMsgId, {
          resolve: (outcome) => {
            clearTimeout(timer)
            resolve(outcome)
          },
        })
      })
      try {
        this.peerSocket.send(JSON.stringify({
          type: 'peer.message.send',
          clientMsgId,
          fromSessionId: senderSessionId,
          fromName: senderName,
          toSessionId: msg.toSessionId,
          toName: msg.toName,
          body: msg.body,
        } satisfies RelayEnvelope))
      } catch (err) {
        const pending = this.pendingAcks.get(clientMsgId)
        if (pending) {
          this.pendingAcks.delete(clientMsgId)
          pending.resolve({
            status: 'failed',
            error: err instanceof Error ? err.message : String(err),
          })
        }
      }
      return await ackPromise
    }

    // Relay socket offline: fall back to HTTPS durable peer inbox.
    const stored = await this.options.client.sendPeerMessage({
      version: 1,
      fromSessionId: senderSessionId,
      fromName: senderName,
      toSessionId: msg.toSessionId,
      toName: msg.toName,
      body: msg.body,
    })
    return { status: stored.status === 'delivered' ? 'delivered' : 'queued' }
  }

  private findLocalSessionIdBySocket(fromAddress: string): string | null {
    const sockPath = fromAddress.startsWith('uds:') ? fromAddress.slice(4) : ''
    if (!sockPath || !existsSync(this.sessionsDir)) return null
    for (const fileName of readdirSync(this.sessionsDir)) {
      if (!fileName.endsWith('.json')) continue
      try {
        const parsed = JSON.parse(readFileSync(path.join(this.sessionsDir, fileName), 'utf8')) as {
          sessionId?: string
          messagingSocketPath?: string
        }
        if (parsed.messagingSocketPath === sockPath && typeof parsed.sessionId === 'string') {
          return parsed.sessionId
        }
      } catch {
        continue
      }
    }
    return null
  }

  /** Syncs project memory before a turn and kicks off remote transcript mirroring in the background. */
  async syncWorkspaceBeforeTurn(args: { cwd: string; claudeHome?: string }): Promise<MemorySyncResult> {
    const claudeHome = args.claudeHome ?? this.claudeHome
    const [projectKey, memoryRoot] = await Promise.all([
      resolveProjectKey(args.cwd),
      resolveMemoryProjectRoot(args.cwd),
    ])
    // Claude Code keys memory by the main repository root (shared by worktrees),
    // while transcripts remain keyed by the active working directory `cwd`.
    const memoryDir = path.join(claudeHome, 'projects', claudeProjectFolder(memoryRoot), 'memory')
    const transcriptProjectDir = path.join(claudeHome, 'projects', claudeProjectFolder(args.cwd))
    mkdirSync(memoryDir, { recursive: true })
    this.memoryWatchTargets.set(projectKey, { memoryDir, projectKey })

    // Refresh local session announcements so other Macs see active chats immediately.
    this.refreshLocalSessionAnnouncements()

    const result = await this.memoryEngine.sync({
      memoryDir,
      projectKey,
      sourceMachine: this.machineName,
    })

    // Background mirror of recent remote / pruned Cloud Mac session transcripts so
    // awaiting pre-turn memory never stalls on multi-MB transcript downloads.
    void this.transcriptEngine.mirrorRecentRemoteSessions({
      localProjectTranscriptDir: transcriptProjectDir,
      projectKey,
      localMachineId: this.machineId,
    }).catch(() => {})

    return result
  }

  /** Pushes local memory deltas and newly appended `.jsonl` bytes after a turn. */
  async syncWorkspaceAfterTurn(args: {
    cwd: string
    claudeHome?: string
    sessionId: string
    slugName: string
    status: 'busy' | 'idle' | 'stopped' | 'completed'
    lastTurnSummary?: string | null
  }): Promise<{ memory: MemorySyncResult | null; uploadedTranscriptBytes: number }> {
    const claudeHome = args.claudeHome ?? this.claudeHome
    const [projectKey, memoryRoot] = await Promise.all([
      resolveProjectKey(args.cwd),
      resolveMemoryProjectRoot(args.cwd),
    ])
    const memoryDir = path.join(claudeHome, 'projects', claudeProjectFolder(memoryRoot), 'memory')
    const transcriptProjectDir = path.join(claudeHome, 'projects', claudeProjectFolder(args.cwd))
    this.memoryWatchTargets.set(projectKey, { memoryDir, projectKey })

    this.refreshLocalSessionAnnouncements()

    let memory: MemorySyncResult | null = null
    try {
      memory = await this.memoryEngine.sync({
        memoryDir,
        projectKey,
        sourceMachine: this.machineName,
      })
    } catch {
      // Never let a memory sync failure prevent uploading the turn's transcript delta.
    }
    const transcriptPath = path.join(transcriptProjectDir, `${args.sessionId}.jsonl`)
    const transcript = await this.transcriptEngine.pushSessionDelta({
      sessionId: args.sessionId,
      transcriptPath,
      projectKey,
      machineId: this.machineId,
      machineName: this.machineName,
      slugName: args.slugName,
      cwd: args.cwd,
      status: args.status,
      lastTurnSummary: args.lastTurnSummary,
    })
    return { memory, uploadedTranscriptBytes: transcript.uploadedBytes }
  }

  /** Downloads a Cloud Mac's `.jsonl` (or any newer appended bytes) so `--resume` is always current. */
  async materializeSessionForResume(args: {
    sessionId: string
    cwd: string
    claudeHome?: string
  }): Promise<{ targetPath: string; appendedBytes: number }> {
    const claudeHome = args.claudeHome ?? this.claudeHome
    const projectFolder = claudeProjectFolder(args.cwd)
    const targetPath = path.join(claudeHome, 'projects', projectFolder, `${args.sessionId}.jsonl`)
    const { appendedBytes } = await this.transcriptEngine.materializeSession({
      sessionId: args.sessionId,
      targetPath,
    })
    return { targetPath, appendedBytes }
  }

  isPeerMeshConnected(): boolean {
    return this.peerSocket !== null
  }

  /** Scans `~/.claude/sessions/*.json` for live local Claude sessions (excluding our own projected proxies). */
  discoverLocalSessions(): CloudPeerPresence[] {
    if (!existsSync(this.sessionsDir)) return []
    const projectedPids = new Set(this.projector.listProjected().map((p) => p.pid))
    const found: CloudPeerPresence[] = []
    for (const fileName of readdirSync(this.sessionsDir)) {
      if (!fileName.endsWith('.json')) continue
      let meta: {
        pid?: number
        sessionId?: string
        cwd?: string
        name?: string
        status?: string
        updatedAt?: number
      }
      try {
        meta = JSON.parse(readFileSync(path.join(this.sessionsDir, fileName), 'utf8')) as typeof meta
      } catch {
        continue
      }
      if (typeof meta.pid !== 'number' || projectedPids.has(meta.pid)) continue
      if (typeof meta.sessionId !== 'string' || !meta.sessionId) continue
      try {
        process.kill(meta.pid, 0)
      } catch {
        continue
      }
      const slug = (typeof meta.name === 'string' && meta.name.trim()) ? meta.name.trim() : meta.sessionId.slice(0, 8)
      found.push({
        sessionId: meta.sessionId,
        machineId: this.machineId,
        machineName: this.machineName,
        slugName: slug,
        peerName: slug.includes('/') ? slug : `${this.machineName}/${slug}`,
        projectKey: 'global',
        cwd: typeof meta.cwd === 'string' && meta.cwd ? meta.cwd : homedir(),
        status: meta.status === 'busy' ? 'busy' : 'idle',
        updatedAt: typeof meta.updatedAt === 'number' ? meta.updatedAt : Date.now(),
      })
    }
    return found
  }

  private refreshLocalSessionAnnouncements(force = false): void {
    const local = this.discoverLocalSessions()
    const fingerprint = JSON.stringify(local.map((s) => [s.sessionId, s.peerName, s.status, s.cwd]).sort())
    if (!force && fingerprint === this.lastAnnouncedFingerprint) return
    this.lastAnnouncedFingerprint = fingerprint
    this.announceLocalSessions(local)
  }

  private ensureLocalSessionWatcher(): void {
    if (this.localSessionPollTimer || this.closed) return
    this.localSessionPollTimer = setInterval(() => {
      if (!this.closed && this.peerSocket) {
        this.refreshLocalSessionAnnouncements()
      }
    }, 5_000)
    this.localSessionPollTimer.unref?.()
  }

  private schedulePeerReconnect(): void {
    if (this.closed || !this.peerMeshConfig || this.reconnectTimer) return
    const delay = this.reconnectBackoffMs
    this.reconnectBackoffMs = Math.min(this.reconnectBackoffMs * 2, 30_000)
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      if (this.closed || !this.peerMeshConfig) return
      void this.connectPeerMesh(this.peerMeshConfig).catch(() => {
        this.schedulePeerReconnect()
      })
    }, delay)
    this.reconnectTimer.unref?.()
  }

  /** Connects to `/v1/relay/peer` so this Mac projects remote peers natively into `~/.claude/sessions/`. */
  async connectPeerMesh(args: {
    relayWsUrl: string
    getAccessToken: () => Promise<string | null>
    connectWebSocket: (url: string, headers: Record<string, string>) => MinimalWebSocketClient
  }): Promise<void> {
    if (this.closed) return
    this.peerMeshConfig = args
    if (this.peerSocket) return
    if (this.peerMeshConnectInFlight) return await this.peerMeshConnectInFlight

    const connecting = (async () => {
      const token = await args.getAccessToken()
      if (this.closed) return
      if (!token) throw new Error('WorkOS access token required for Cloud Peer Mesh')
      const base = args.relayWsUrl.replace(/\/$/, '')
      const qs = new URLSearchParams({
        machineId: this.machineId,
        machineName: this.machineName,
      })
      const ws = args.connectWebSocket(`${base}/v1/relay/peer?${qs.toString()}`, {
        authorization: `Bearer ${token}`,
      })
      this.pendingPeerSocket = ws
      let openSettled = false
      let resolveOpen!: () => void
      let rejectOpen!: (err: Error) => void
      const openPromise = new Promise<void>((resolve, reject) => {
        resolveOpen = resolve
        rejectOpen = reject
      })
      let handshakeTimer: ReturnType<typeof setTimeout> | null = null
      const settleOpen = (err?: Error) => {
        if (openSettled) return
        openSettled = true
        if (handshakeTimer) {
          clearTimeout(handshakeTimer)
          handshakeTimer = null
        }
        if (this.abortPendingPeerConnect === abortConnect) {
          this.abortPendingPeerConnect = null
        }
        if (err) rejectOpen(err)
        else resolveOpen()
      }
      const abortConnect = (err: Error) => {
        if (this.pendingPeerSocket === ws) {
          this.pendingPeerSocket = null
        }
        try { ws.close() } catch { /* ignore */ }
        settleOpen(err)
      }
      this.abortPendingPeerConnect = abortConnect
      handshakeTimer = setTimeout(() => {
        abortConnect(new Error('Cloud Peer Mesh WebSocket handshake timed out'))
      }, this.peerConnectTimeoutMs)

      ws.onOpen(() => {
        settleOpen()
      })
      ws.onError((err) => {
        if (!openSettled) {
          abortConnect(err)
        }
      })
      ws.onClose(() => {
        if (!openSettled) {
          if (this.pendingPeerSocket === ws) {
            this.pendingPeerSocket = null
          }
          settleOpen(new Error('Cloud Peer Mesh WebSocket closed before opening'))
          return
        }
        if (this.peerSocket === ws) {
          this.peerSocket = null
          this.failPendingAcks('Cloud Peer Mesh disconnected')
          if (!this.closed) {
            // Clear stale projected remote peers while offline, then reconnect with fresh auth.
            void this.projector.reconcile([]).catch(() => {})
            this.schedulePeerReconnect()
          }
        }
      })
      try {
        await openPromise
      } catch (err) {
        if (this.closed) return
        throw err
      } finally {
        if (this.pendingPeerSocket === ws) {
          this.pendingPeerSocket = null
        }
      }
      if (this.closed) {
        try { ws.close() } catch { /* ignore */ }
        return
      }
      if (this.peerSocket && this.peerSocket !== ws) {
        try { this.peerSocket.close() } catch { /* ignore */ }
      }
      this.peerSocket = ws
      this.reconnectBackoffMs = 1_000
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer)
        this.reconnectTimer = null
      }
      ws.onMessage((raw) => {
        let msg: RelayEnvelope
        try {
          msg = JSON.parse(raw) as RelayEnvelope
        } catch {
          return
        }
        if (msg.type === 'peer.presence.snapshot') {
          void this.projector.reconcile(msg.peers).catch(() => {})
        } else if (msg.type === 'peer.message.deliver') {
          void this.handleInboundPeerMessage(msg.message)
        } else if (msg.type === 'peer.message.ack' && msg.clientMsgId) {
          const pending = this.pendingAcks.get(msg.clientMsgId)
          if (pending) {
            this.pendingAcks.delete(msg.clientMsgId)
            pending.resolve({ status: msg.status, error: msg.error })
          }
        } else if (msg.type === 'memory.updated') {
          const watched = this.memoryWatchTargets.get(msg.projectKey)
          if (watched) {
            void this.memoryEngine.sync({
              memoryDir: watched.memoryDir,
              projectKey: watched.projectKey,
              sourceMachine: this.machineName,
            }).catch(() => {})
          }
        }
      })
      this.ensureLocalSessionWatcher()
      // Discover and announce live local Claude sessions immediately so queued messages drain.
      this.refreshLocalSessionAnnouncements(true)
    })().finally(() => {
      if (this.peerMeshConnectInFlight === connecting) {
        this.peerMeshConnectInFlight = null
      }
    })
    this.peerMeshConnectInFlight = connecting
    await connecting
  }

  private async handleInboundPeerMessage(message: CloudPeerMessageRecord): Promise<void> {
    const delivered = await this.projector.deliverInboundMessage(message).catch(() => false)
    const status = delivered ? 'delivered' : 'queued'
    if (this.peerSocket) {
      try {
        this.peerSocket.send(JSON.stringify({
          type: 'peer.message.ack',
          msgId: message.id,
          status,
        } satisfies RelayEnvelope))
        return
      } catch {
        // Fall through to HTTP ack when delivered.
      }
    }
    if (delivered) {
      await this.options.client.ackPeerMessage(message.id).catch(() => {})
    }
  }

  /** Announces (or updates) this Mac's active sessions to the Cloud Relay peer mesh. */
  announceLocalSessions(sessions: readonly CloudPeerPresence[]): void {
    this.announcedSessions.clear()
    for (const s of sessions) {
      this.announcedSessions.set(s.sessionId, {
        ...s,
        machineId: this.machineId,
        machineName: this.machineName,
        peerName: s.peerName || `${this.machineName}/${s.slugName}`,
      })
    }
    this.flushPresenceAnnounce()
  }

  private flushPresenceAnnounce(): void {
    if (!this.peerSocket) return
    this.peerSocket.send(JSON.stringify({
      type: 'peer.presence.announce',
      machineId: this.machineId,
      machineName: this.machineName,
      sessions: [...this.announcedSessions.values()],
    } satisfies RelayEnvelope))
  }

  listProjectedPeers() {
    return this.projector.listProjected()
  }

  private failPendingAcks(error: string): void {
    for (const [clientMsgId, pending] of this.pendingAcks) {
      this.pendingAcks.delete(clientMsgId)
      pending.resolve({ status: 'failed', error })
    }
  }

  close(): void {
    this.closed = true
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.localSessionPollTimer) {
      clearInterval(this.localSessionPollTimer)
      this.localSessionPollTimer = null
    }
    this.abortPendingPeerConnect?.(new Error('CloudSyncCoordinator closed'))
    if (this.pendingPeerSocket) {
      try { this.pendingPeerSocket.close() } catch { /* ignore */ }
      this.pendingPeerSocket = null
    }
    if (this.peerSocket) {
      try { this.peerSocket.close() } catch { /* ignore */ }
      this.peerSocket = null
    }
    this.failPendingAcks('CloudSyncCoordinator closed')
    this.projector.close()
  }
}
