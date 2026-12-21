import { randomBytes, timingSafeEqual } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { chmodSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server as NetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { app } from 'electron'
import { shellQuote, type ScriptChildHandle } from '@main/lib/remote-macs/host'
import type { RemoteHostTransport } from '@main/lib/remote-macs/transport'

const STDIO_BRIDGE_CLIENT_CJS = `'use strict';
const fs = require('node:fs');
const net = require('node:net');
const [socketPath, tokenPath, vmId, ...cmdParts] = process.argv.slice(2);
const commandLine = cmdParts.join(' ');
const token = fs.readFileSync(tokenPath, 'utf8').trim();
const sock = net.createConnection(socketPath);
let buf = '';
let exited = false;
const send = (obj) => { if (!sock.destroyed) sock.write(JSON.stringify(obj) + '\\n'); };
sock.on('connect', () => {
  send({ t: 'start', token, vmId, commandLine });
  process.stdin.on('data', (chunk) => send({ t: 'stdin', b64: Buffer.from(chunk).toString('base64') }));
  process.stdin.on('end', () => send({ t: 'eof' }));
  process.stdin.resume();
});
sock.on('data', (chunk) => {
  buf += chunk.toString('utf8');
  for (let nl = buf.indexOf('\\n'); nl >= 0; nl = buf.indexOf('\\n')) {
    const line = buf.slice(0, nl);
    buf = buf.slice(nl + 1);
    if (!line) continue;
    try {
      const msg = JSON.parse(line);
      if (msg.t === 'stdout') process.stdout.write(Buffer.from(msg.b64, 'base64'));
      else if (msg.t === 'stderr') process.stderr.write(Buffer.from(msg.b64, 'base64'));
      else if (msg.t === 'exit') { exited = true; process.exit(typeof msg.code === 'number' ? msg.code : 1); }
    } catch {}
  }
});
sock.on('close', () => { if (!exited) process.exit(1); });
sock.on('error', (err) => { process.stderr.write(String(err) + '\\n'); process.exit(1); });
process.on('SIGTERM', () => { send({ t: 'kill' }); });
process.on('SIGINT', () => { send({ t: 'kill' }); });
`

export class CloudExecutionBridge {
  private stopped = false
  private cleanup: (() => void) | undefined
  private stdioBridge: { server: NetServer; socketPath: string; tokenPath: string; scriptPath: string; launcherPath: string; token: string } | null = null
  constructor(private readonly getTransport: (vmId: string) => Promise<RemoteHostTransport>) {}

  private ensureStdioBridge(): { socketPath: string; tokenPath: string; launcherPath: string } {
    if (this.stopped) throw Error('Cloud execution is stopped')
    if (this.stdioBridge) {
      return {
        socketPath: this.stdioBridge.socketPath,
        tokenPath: this.stdioBridge.tokenPath,
        launcherPath: this.stdioBridge.launcherPath,
      }
    }
    const id = `${process.pid}-${randomBytes(6).toString('hex')}`
    const socketPath = join(tmpdir(), `radius-cloud-stdio-${id}.sock`)
    const tokenPath = join(tmpdir(), `radius-cloud-stdio-${id}.tok`)
    const scriptPath = join(tmpdir(), `radius-cloud-stdio-${id}.cjs`)
    const launcherPath = join(tmpdir(), `radius-cloud-exec-${id}.sh`)
    const token = randomBytes(32).toString('hex')
    writeFileSync(tokenPath, token, { mode: 0o600 })
    writeFileSync(scriptPath, STDIO_BRIDGE_CLIENT_CJS, { mode: 0o600 })
    writeFileSync(
      launcherPath,
      `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${shellQuote(process.execPath)} ${shellQuote(scriptPath)} "$@"\n`,
      { mode: 0o700 },
    )

    const tokenBuf = Buffer.from(token, 'utf8')
    const server = createServer((conn) => {
      let buf = ''
      let remoteHandle: import('@main/lib/remote-macs/transport').RemoteProcessHandle | null = null
      let cancelled = false
      const pendingStdin: Buffer[] = []
      let pendingEof = false
      const sendFrame = (obj: Record<string, unknown>) => {
        if (!conn.destroyed) conn.write(`${JSON.stringify(obj)}\n`)
      }
      const cancelRemote = () => {
        cancelled = true
        remoteHandle?.kill()
      }

      conn.on('data', (chunk) => {
        buf += chunk.toString('utf8')
        for (let nl = buf.indexOf('\n'); nl >= 0; nl = buf.indexOf('\n')) {
          const line = buf.slice(0, nl)
          buf = buf.slice(nl + 1)
          if (!line) continue
          let msg: { t?: string; token?: string; vmId?: string; commandLine?: string; b64?: string }
          try {
            msg = JSON.parse(line) as typeof msg
          } catch {
            continue
          }
          if (msg.t === 'start') {
            const supplied = Buffer.from(String(msg.token ?? ''), 'utf8')
            if (supplied.length !== tokenBuf.length || !timingSafeEqual(supplied, tokenBuf) || !msg.vmId) {
              sendFrame({ t: 'stderr', b64: Buffer.from('Unauthorized cloud stdio bridge\n').toString('base64') })
              sendFrame({ t: 'exit', code: 1 })
              conn.end()
              return
            }
            const targetVmId = msg.vmId
            const cmdLine = String(msg.commandLine ?? '')
            void (async () => {
              try {
                if (this.stopped) return
                const transport = await this.getTransport(targetVmId)
                if (cancelled || this.stopped) return
                const handle = await transport.spawn('/bin/sh', ['-c', cmdLine], { binary: true })
                if (cancelled || this.stopped) {
                  handle.kill()
                  return
                }
                remoteHandle = handle
                for (const data of pendingStdin.splice(0)) handle.writeStdin(data)
                if (pendingEof) handle.endStdin?.()
                handle.on('stdout', (c: string | Buffer) => {
                  const b = Buffer.isBuffer(c) ? c : Buffer.from(c, 'utf8')
                  sendFrame({ t: 'stdout', b64: b.toString('base64') })
                })
                handle.on('stderr', (c: string | Buffer) => {
                  const b = Buffer.isBuffer(c) ? c : Buffer.from(c, 'utf8')
                  sendFrame({ t: 'stderr', b64: b.toString('base64') })
                })
                handle.once('exit', (code: number | null) => {
                  sendFrame({ t: 'exit', code: code ?? 0 })
                  conn.end()
                })
              } catch (err) {
                if (cancelled) return
                const text = `${err instanceof Error ? err.message : String(err)}\n`
                sendFrame({ t: 'stderr', b64: Buffer.from(text).toString('base64') })
                sendFrame({ t: 'exit', code: 1 })
                conn.end()
              }
            })()
          } else if (msg.t === 'stdin' && typeof msg.b64 === 'string') {
            const data = Buffer.from(msg.b64, 'base64')
            if (remoteHandle) remoteHandle.writeStdin(data)
            else pendingStdin.push(data)
          } else if (msg.t === 'eof') {
            if (remoteHandle) remoteHandle.endStdin?.()
            else pendingEof = true
          } else if (msg.t === 'kill') {
            cancelRemote()
          }
        }
      })
      conn.on('close', cancelRemote)
      conn.on('error', cancelRemote)
    })

    server.listen(socketPath, () => {
      try { chmodSync(socketPath, 0o600) } catch { /* ignore */ }
    })
    server.unref()

    const cleanupBridge = () => {
      try { server.close() } catch { /* ignore */ }
      for (const p of [socketPath, tokenPath, scriptPath, launcherPath]) {
        try { rmSync(p, { force: true }) } catch { /* ignore */ }
      }
    }
    this.cleanup = cleanupBridge
    app.once('will-quit', cleanupBridge)

    this.stdioBridge = { server, socketPath, tokenPath, scriptPath, launcherPath, token }
    return { socketPath, tokenPath, launcherPath }
  }

  cloudHostCommand(vmId: string, commandLine: string): { program: string; args: string[] } {
    const bridge = this.ensureStdioBridge()
    return {
      program: bridge.launcherPath,
      args: [bridge.socketPath, bridge.tokenPath, vmId, commandLine],
    }
  }

  getStdioBridgeInfo() { return this.ensureStdioBridge() }

  dispose(): void {
    this.stopped = true
    this.cleanup?.()
  }

  spawnCloudScript(vmId: string, script: string, name: string, args: readonly string[]): ScriptChildHandle {
    if (this.stopped) throw Error('Cloud execution is stopped')
    const emitter = new EventEmitter()
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    let remoteKill: (() => void) | null = null
    let killed = false
    const bufferedStdin: Buffer[] = []
    let stdinEnded = false
    let writeRemote: ((chunk: Buffer) => void) | null = null
    let endRemote: (() => void) | null = null

    stdin.on('data', (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8')
      if (writeRemote) writeRemote(buf)
      else bufferedStdin.push(buf)
    })
    stdin.on('end', () => {
      stdinEnded = true
      endRemote?.()
    })

    const proc: ScriptChildHandle = Object.assign(emitter, {
      stdin,
      stdout,
      stderr,
      kill: () => {
        killed = true
        remoteKill?.()
        return true
      },
    })

    void (async () => {
      try {
        const transport = await this.getTransport(vmId)
        if (killed || this.stopped) {
          stdout.end()
          stderr.end()
          emitter.emit('close', null)
          return
        }
        const handle = await transport.spawn('/bin/sh', ['-c', script, name, ...args], { binary: true })
        remoteKill = () => handle.kill()
        if (killed || this.stopped) {
          handle.kill()
          stdout.end()
          stderr.end()
          emitter.emit('close', null)
          return
        }
        writeRemote = (buf) => handle.writeStdin(buf)
        endRemote = () => handle.endStdin?.()
        for (const pending of bufferedStdin.splice(0)) handle.writeStdin(pending)
        if (stdinEnded) handle.endStdin?.()
        handle.on('stdout', (chunk: string | Buffer) => stdout.write(chunk))
        handle.on('stderr', (chunk: string | Buffer) => stderr.write(chunk))
        handle.once('exit', (code: number | null) => {
          stdout.end()
          stderr.end()
          emitter.emit('close', code)
        })
      } catch (error) {
        stderr.end(error instanceof Error ? error.message : String(error))
        stdout.end()
        emitter.emit('error', error instanceof Error ? error : new Error(String(error)))
        emitter.emit('close', 1)
      }
    })()

    return proc
  }

}

let bridge: CloudExecutionBridge | undefined
let stopped = false
/** Synchronous handles and command descriptions stay available at boot.
 * Network/credential machinery is evaluated only when a transport is needed. */
export function getCloudExecutionBridge(
  load: () => Promise<{ getTransportForBridge(vmId: string): Promise<RemoteHostTransport> }>,
): CloudExecutionBridge {
  if (stopped) throw Error('Cloud execution is stopped')
  bridge ??= new CloudExecutionBridge(async vmId => {
    const controller = await load()
    if (stopped) throw Error('Cloud execution is stopped')
    return controller.getTransportForBridge(vmId)
  })
  return bridge
}
export function stopCloudExecutionBridge(): void {
  stopped = true
  bridge?.dispose()
}

