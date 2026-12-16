import { spawn, execFileSync, type ChildProcess } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { homedir } from 'node:os'
import path from 'node:path'

import type { CloudPeerMessageRecord, CloudPeerPresence } from '@inspector/contracts/cloud-agents'

export interface OutboundProjectedPeerMessage {
  toSessionId: string
  toName: string
  fromAddress: string
  msgId: string
  body: string
}

export interface NativePeerProjectorOptions {
  /** Directory where Claude Code reads session JSON and `.key` files (default `~/.claude/sessions`). */
  sessionsDir?: string
  /** Directory where Claude Code connects to peer Unix sockets (default `/tmp/cc-socks`). */
  socksDir?: string
  /** Node binary used to spawn the lightweight UDS proxy helper (default `process.execPath`). */
  nodeExecutable?: string
  /** Bounded startup timeout for the UDS proxy child to bind and report ready (default `5_000` ms). */
  startupTimeoutMs?: number
  /** Custom spawn implementation (primarily for deterministic lifecycle tests). */
  spawnProcess?: typeof spawn
  /** Called whenever a local Claude session sends a `SendMessage` frame to a projected remote peer. */
  onOutboundMessage: (
    msg: OutboundProjectedPeerMessage,
  ) => Promise<{ status: 'delivered' | 'queued' | 'failed'; error?: string }>
}

/**
 * Tiny self-contained UDS proxy worker run as one child PID per projected remote
 * peer so Claude Code's native `ListAgents` liveness check (`kill(pid, 0)` + `procStart`)
 * and `SendMessage` UDS framing (`peerProtocol: 1`) work with zero custom MCP tools.
 */
const PEER_PROXY_SCRIPT = `'use strict';
const { createHash, timingSafeEqual } = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');

const sockPath = process.env.RADIUS_PEER_SOCK || '';
const peerToken = process.env.RADIUS_PEER_TOKEN || '';
if (!sockPath || !peerToken) process.exit(1);
const expectedHash = createHash('sha256').update(peerToken, 'utf8').digest();
try { fs.rmSync(sockPath, { force: true }); } catch {}

function tokenOk(provided) {
  if (typeof provided !== 'string' || !provided) return false;
  const h = createHash('sha256').update(provided, 'utf8').digest();
  return timingSafeEqual(h, expectedHash);
}

const server = net.createServer((conn) => {
  let authed = false;
  let buf = '';
  conn.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    for (let nl = buf.indexOf('\\n'); nl >= 0; nl = buf.indexOf('\\n')) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let frame;
      try { frame = JSON.parse(line); } catch { continue; }
      if (frame.type === 'auth') {
        if (tokenOk(frame.token)) {
          authed = true;
        } else {
          conn.destroy();
          return;
        }
        continue;
      }
      if (!authed) {
        conn.destroy();
        return;
      }
      if (frame.type === 'user') {
        process.stdout.write(JSON.stringify({
          kind: 'outbound',
          from: typeof frame.from === 'string' ? frame.from : '',
          msg_id: typeof frame.msg_id === 'string' ? frame.msg_id : '',
          content: typeof frame.content === 'string'
            ? frame.content
            : (typeof frame.message === 'string' ? frame.message : ''),
        }) + '\\n');
      }
    }
  });
});

server.listen(sockPath, () => {
  try { fs.chmodSync(sockPath, 0o600); } catch {}
  process.stdout.write(JSON.stringify({ kind: 'ready', pid: process.pid }) + '\\n');
});

const shutdown = () => {
  try { server.close(); } catch {}
  try { fs.rmSync(sockPath, { force: true }); } catch {}
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
`

interface ProjectedPeerEntry {
  peer: CloudPeerPresence
  pid: number
  procStart: string
  peerToken: string
  socketPath: string
  sessionJsonPath: string
  keyFilePath: string
  child: ChildProcess
}

function readProcessStartTime(pid: number): string {
  try {
    return execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 2_000 }).trim()
  } catch {
    return new Date().toUTCString()
  }
}

function canonicalSocketPath(sockPath: string): string {
  try {
    return realpathSync(sockPath)
  } catch {
    const dir = path.dirname(sockPath)
    try {
      return path.join(realpathSync(dir), path.basename(sockPath))
    } catch {
      return path.resolve(sockPath)
    }
  }
}

export function derivePeerKeyFileName(pid: number, socketPath: string): string {
  const hash = createHash('sha256').update(canonicalSocketPath(socketPath)).digest('hex')
  return `${pid}.${hash}.key`
}

/**
 * Sends a Claude Code `peerProtocol: 1` NDJSON frame to a local UDS socket
 * after reading its `<pid>.<sha256(sockPath)>.key` authentication token.
 */
export async function sendFrameToLocalPeerSocket(args: {
  sessionsDir: string
  socketPath: string
  targetPid: number
  frame: Record<string, unknown>
  connectSocket?: typeof createConnection
}): Promise<boolean> {
  const keyFile = path.join(args.sessionsDir, derivePeerKeyFileName(args.targetPid, args.socketPath))
  let peerToken = ''
  try {
    const parsed = JSON.parse(readFileSync(keyFile, 'utf8')) as { peerToken?: unknown }
    if (typeof parsed.peerToken === 'string') peerToken = parsed.peerToken
  } catch {
    return false
  }
  if (!peerToken) return false

  const connect = args.connectSocket ?? createConnection
  return await new Promise<boolean>((resolve) => {
    const conn = connect(args.socketPath)
    let settled = false
    const finish = (ok: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(ok)
    }
    const timer = setTimeout(() => {
      conn.destroy()
      finish(false)
    }, 3_000)
    timer.unref?.()
    conn.on('error', () => finish(false))
    conn.on('close', () => finish(false))
    conn.on('connect', () => {
      conn.write(`${JSON.stringify({ type: 'auth', token: peerToken })}\n`)
      conn.write(`${JSON.stringify(args.frame)}\n`, (err) => {
        conn.end()
        finish(!err)
      })
    })
  })
}

/**
 * Projects remote active peers (from Cloud Macs and other online Macs) into
 * Claude Code's native `~/.claude/sessions/` and `/tmp/cc-socks/` so built-in
 * `ListAgents` and `SendMessage` work transparently across machines.
 */
export class NativePeerProjector {
  private readonly sessionsDir: string
  private readonly socksDir: string
  private readonly nodeExecutable: string
  private readonly startupTimeoutMs: number
  private readonly spawnProcess: typeof spawn
  private readonly projected = new Map<string, ProjectedPeerEntry>()
  private readonly pendingSpawns = new Set<(err: Error) => void>()
  private reconcileQueue: Promise<void> = Promise.resolve()
  private desiredPeerIds = new Set<string>()
  private closed = false

  constructor(private readonly options: NativePeerProjectorOptions) {
    this.sessionsDir = options.sessionsDir ?? path.join(homedir(), '.claude', 'sessions')
    this.socksDir = options.socksDir ?? '/tmp/cc-socks'
    this.nodeExecutable = options.nodeExecutable ?? process.execPath
    this.startupTimeoutMs = Math.max(1, options.startupTimeoutMs ?? 5_000)
    this.spawnProcess = options.spawnProcess ?? spawn
  }

  private killChildProcess(child: ChildProcess): void {
    try { child.kill('SIGTERM') } catch { /* ignore */ }
  }

  private cleanupProxyFiles(paths: readonly string[]): void {
    for (const p of paths) {
      try { rmSync(p, { force: true }) } catch { /* ignore */ }
    }
  }

  /** Lists active projected remote peer entries (useful for diagnostics & tests). */
  listProjected(): Array<{
    sessionId: string
    peerName: string
    pid: number
    socketPath: string
    sessionJsonPath: string
    keyFilePath: string
    status: 'busy' | 'idle'
  }> {
    return [...this.projected.values()].map((e) => ({
      sessionId: e.peer.sessionId,
      peerName: e.peer.peerName,
      pid: e.pid,
      socketPath: e.socketPath,
      sessionJsonPath: e.sessionJsonPath,
      keyFilePath: e.keyFilePath,
      status: e.peer.status,
    }))
  }

  private writeSessionMetadata(entry: ProjectedPeerEntry): void {
    const nowMs = Date.now()
    const payload = {
      pid: entry.pid,
      sessionId: entry.peer.sessionId,
      cwd: entry.peer.cwd,
      startedAt: entry.peer.updatedAt || nowMs,
      procStart: entry.procStart,
      version: '2.1.332',
      peerProtocol: 1,
      peerFeatures: ['notify_idle', 'reply_across_default_dirs'],
      kind: 'interactive',
      entrypoint: 'cli',
      pidDomain: process.platform,
      asksForConvertedSkills: null,
      messagingSocketPath: entry.socketPath,
      name: entry.peer.peerName,
      nameSource: 'custom',
      nameSince: entry.peer.updatedAt || nowMs,
      status: entry.peer.status,
      updatedAt: nowMs,
      statusUpdatedAt: nowMs,
    }
    writeFileSync(entry.sessionJsonPath, JSON.stringify(payload), { encoding: 'utf8', mode: 0o644 })
  }

  private async spawnProxyForPeer(peer: CloudPeerPresence): Promise<ProjectedPeerEntry> {
    if (this.closed) {
      throw new Error('NativePeerProjector closed')
    }
    mkdirSync(this.sessionsDir, { recursive: true, mode: 0o700 })
    mkdirSync(this.socksDir, { recursive: true, mode: 0o700 })
    const peerToken = randomBytes(16).toString('hex')
    // Use a temporary placeholder path first, or pass the exact pid-based path after spawn?
    // Passing a unique pre-chosen socket path under `socksDir` works immediately because
    // Claude Code validates `messagingSocketPath` against `^/tmp/cc-socks/...` and hashes it.
    const sockFile = `proxy-${randomBytes(4).toString('hex')}.sock`
    const socketPath = path.join(this.socksDir, sockFile)

    const child = this.spawnProcess(this.nodeExecutable, ['-e', PEER_PROXY_SCRIPT], {
      stdio: ['ignore', 'pipe', 'ignore'],
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        RADIUS_PEER_SOCK: socketPath,
        RADIUS_PEER_TOKEN: peerToken,
      },
    })

    const pid = child.pid
    if (!pid) {
      child.on('error', () => { /* ignore deferred spawn error (e.g. ENOENT) */ })
      this.killChildProcess(child)
      this.cleanupProxyFiles([socketPath])
      throw new Error(`Failed to spawn UDS peer proxy for ${peer.peerName}`)
    }

    // Wait for proxy to bind socketPath before publishing session metadata.
    await new Promise<void>((resolve, reject) => {
      let buf = ''
      let settled = false
      const cleanupListeners = () => {
        clearTimeout(timer)
        this.pendingSpawns.delete(abortStartup)
        child.stdout?.off('data', onData)
        child.off('exit', onExit)
        child.off('error', onError)
      }
      const abortStartup = (err: Error) => {
        if (settled) return
        settled = true
        cleanupListeners()
        this.killChildProcess(child)
        this.cleanupProxyFiles([socketPath])
        reject(err)
      }
      const timer = setTimeout(() => {
        abortStartup(new Error('UDS peer proxy startup timed out'))
      }, this.startupTimeoutMs)
      timer.unref?.()
      const onData = (chunk: Buffer) => {
        buf += chunk.toString('utf8')
        for (let nl = buf.indexOf('\n'); nl >= 0; nl = buf.indexOf('\n')) {
          const line = buf.slice(0, nl).trim()
          buf = buf.slice(nl + 1)
          if (!line) continue
          try {
            const msg = JSON.parse(line) as { kind?: string }
            if (msg.kind === 'ready') {
              if (settled) return
              settled = true
              cleanupListeners()
              resolve()
              return
            }
          } catch {
            // ignore
          }
        }
      }
      const onExit = (code: number | null) => {
        if (settled) return
        settled = true
        cleanupListeners()
        this.cleanupProxyFiles([socketPath])
        reject(new Error(`UDS peer proxy exited early (code=${code ?? 'null'})`))
      }
      const onError = (err: Error) => {
        abortStartup(err)
      }
      this.pendingSpawns.add(abortStartup)
      child.stdout?.on('data', onData)
      child.once('exit', onExit)
      child.once('error', onError)
      if (this.closed) {
        abortStartup(new Error('NativePeerProjector closed'))
      }
    })
    child.on('error', () => { /* ignore post-startup child process errors */ })

    const procStart = readProcessStartTime(pid)
    const keyFilePath = path.join(this.sessionsDir, derivePeerKeyFileName(pid, socketPath))
    const sessionJsonPath = path.join(this.sessionsDir, `${pid}.json`)

    writeFileSync(
      keyFilePath,
      JSON.stringify({ peerToken, procStart, pidDomain: process.platform }),
      { encoding: 'utf8', mode: 0o600 },
    )
    try { chmodSync(keyFilePath, 0o600) } catch { /* ignore */ }

    const entry: ProjectedPeerEntry = {
      peer,
      pid,
      procStart,
      peerToken,
      socketPath,
      sessionJsonPath,
      keyFilePath,
      child,
    }
    this.writeSessionMetadata(entry)

    // Listen for outbound messages forwarded from local Claude sessions via this UDS proxy.
    let outBuf = ''
    child.stdout?.on('data', (chunk: Buffer) => {
      outBuf += chunk.toString('utf8')
      for (let nl = outBuf.indexOf('\n'); nl >= 0; nl = outBuf.indexOf('\n')) {
        const line = outBuf.slice(0, nl).trim()
        outBuf = outBuf.slice(nl + 1)
        if (!line) continue
        let msg: { kind?: string; from?: string; msg_id?: string; content?: string }
        try {
          msg = JSON.parse(line) as typeof msg
        } catch {
          continue
        }
        if (msg.kind !== 'outbound' || !msg.content) continue
        const fromAddress = msg.from ?? ''
        const msgId = msg.msg_id || randomBytes(8).toString('hex')
        void this.options.onOutboundMessage({
          toSessionId: entry.peer.sessionId,
          toName: entry.peer.peerName,
          fromAddress,
          msgId,
          body: msg.content,
        }).then(async (outcome) => {
          // If sender included a local `uds:/path/to/<pid>.sock`, send back native `peer_message_status`.
          const senderSock = fromAddress.startsWith('uds:') ? fromAddress.slice(4) : ''
          const pidMatch = senderSock.match(/\/(\d+)\.sock$/u)
          if (senderSock && pidMatch?.[1] && existsSync(senderSock)) {
            const status = outcome.status === 'delivered' ? 'delivered' : outcome.status === 'queued' ? 'held' : 'refused'
            await sendFrameToLocalPeerSocket({
              sessionsDir: this.sessionsDir,
              socketPath: senderSock,
              targetPid: Number(pidMatch[1]),
              frame: {
                type: 'control',
                action: 'peer_message_status',
                orig_msg_id: msgId,
                status,
              },
            }).catch(() => {})
          }
        }).catch(() => {})
      }
    })

    child.once('exit', () => {
      if (this.projected.get(peer.sessionId)?.pid === pid) {
        this.projected.delete(peer.sessionId)
      }
      this.cleanupProxyFiles([sessionJsonPath, keyFilePath, socketPath])
    })

    return entry
  }

  private removeEntry(sessionId: string): void {
    const entry = this.projected.get(sessionId)
    if (!entry) return
    this.projected.delete(sessionId)
    this.killChildProcess(entry.child)
    this.cleanupProxyFiles([entry.sessionJsonPath, entry.keyFilePath, entry.socketPath])
  }

  /**
   * Reconciles the local `~/.claude/sessions/` projection against the latest remote
   * peer snapshot. Serialized so overlapping presence updates never spawn duplicate
   * proxy children or leak an unfinished spawn after removal/close.
   */
  reconcile(remotePeers: readonly CloudPeerPresence[]): Promise<void> {
    this.desiredPeerIds = new Set(remotePeers.map((p) => p.sessionId))
    const run = this.reconcileQueue.then(() => this.applyReconcile(remotePeers))
    this.reconcileQueue = run.catch(() => {})
    return run
  }

  private async applyReconcile(remotePeers: readonly CloudPeerPresence[]): Promise<void> {
    if (this.closed) return
    const incomingIds = new Set(remotePeers.map((p) => p.sessionId))
    for (const existingId of [...this.projected.keys()]) {
      if (!incomingIds.has(existingId)) {
        this.removeEntry(existingId)
      }
    }
    for (const peer of remotePeers) {
      if (this.closed || !this.desiredPeerIds.has(peer.sessionId)) continue
      const existing = this.projected.get(peer.sessionId)
      if (existing) {
        existing.peer = peer
        this.writeSessionMetadata(existing)
      } else {
        let entry: ProjectedPeerEntry
        try {
          entry = await this.spawnProxyForPeer(peer)
        } catch (err) {
          if (this.closed) return
          throw err
        }
        if (this.closed || !this.desiredPeerIds.has(peer.sessionId)) {
          this.killChildProcess(entry.child)
          this.cleanupProxyFiles([entry.sessionJsonPath, entry.keyFilePath, entry.socketPath])
          continue
        }
        this.projected.set(peer.sessionId, entry)
      }
    }
  }

  /**
   * Delivers an inbound cross-machine peer message from `cloud-agents-relay`
   * directly into the target local Claude session's UDS socket.
   */
  async deliverInboundMessage(message: CloudPeerMessageRecord): Promise<boolean> {
    if (!existsSync(this.sessionsDir)) return false
    const projectedPids = new Set([...this.projected.values()].map((e) => e.pid))
    for (const fileName of readdirSync(this.sessionsDir)) {
      if (!fileName.endsWith('.json')) continue
      let meta: { pid?: number; sessionId?: string; messagingSocketPath?: string }
      try {
        meta = JSON.parse(readFileSync(path.join(this.sessionsDir, fileName), 'utf8')) as typeof meta
      } catch {
        continue
      }
      if (typeof meta.pid !== 'number' || projectedPids.has(meta.pid)) continue
      if (meta.sessionId !== message.toSessionId || !meta.messagingSocketPath) continue
      const fromProxy = this.projected.get(message.fromSessionId)
      const fromAddress = fromProxy ? `uds:${fromProxy.socketPath}` : `cloud:${message.fromName}`
      return await sendFrameToLocalPeerSocket({
        sessionsDir: this.sessionsDir,
        socketPath: meta.messagingSocketPath,
        targetPid: meta.pid,
        frame: {
          type: 'user',
          from: fromAddress,
          msg_id: message.id,
          content: message.body,
        },
      })
    }
    return false
  }

  /** Tears down all projected UDS proxies and cleans up all session/key/socket files. */
  close(): void {
    this.closed = true
    this.desiredPeerIds.clear()
    for (const abortStartup of [...this.pendingSpawns]) {
      abortStartup(new Error('NativePeerProjector closed'))
    }
    this.pendingSpawns.clear()
    for (const sessionId of [...this.projected.keys()]) {
      this.removeEntry(sessionId)
    }
  }
}
