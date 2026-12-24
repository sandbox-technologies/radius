import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { once } from 'node:events'
import { connectAcp, type AcpClient } from '@main/lib/acp/connection.ts'

export const GOOGLE_ACP_AUTH_METHOD = 'oauth-personal'
const LOGIN_TIMEOUT_MS = 5 * 60_000

type AcpLoginOptions = {
  label: string
  signal?: AbortSignal
  spawn: (signal: AbortSignal) => Promise<ChildProcessWithoutNullStreams> | ChildProcessWithoutNullStreams
  requestErrorMessage: (message: string) => string
  verify?: (acp: AcpClient) => Promise<void>
}

const activeLogins = new Map<string, { signal?: AbortSignal; completion: Promise<void> }>()

export function acpRequestError(error: unknown): { code: number; message: string } | undefined {
  // The SDK rejects requests with the JSON-RPC error object.
  if (typeof error === 'object' && error !== null && 'code' in error &&
    typeof error.code === 'number' && 'message' in error && typeof error.message === 'string') {
    return { code: error.code, message: error.message }
  }
  return undefined
}

export async function runAcpLogin(options: AcpLoginOptions): Promise<void> {
  const { label, signal } = options
  // A replacement has to wait for the canceled child to release its CLI config.
  let current = activeLogins.get(label)
  while (current?.signal?.aborted) {
    await current.completion.catch(() => {})
    current = activeLogins.get(label)
  }
  if (signal?.aborted) throw new DOMException(`${label} sign-in canceled.`, 'AbortError')
  if (current) throw new Error(`${label} sign-in is already in progress.`)

  const completion = authenticate(options)
  activeLogins.set(label, { signal, completion })
  try {
    await completion
  } finally {
    activeLogins.delete(label)
  }
}

async function authenticate({ label, signal, spawn, requestErrorMessage, verify }: AcpLoginOptions): Promise<void> {
  const deadline = AbortSignal.timeout(LOGIN_TIMEOUT_MS)
  const loginSignal = signal ? AbortSignal.any([signal, deadline]) : deadline
  try {
    // Attach listeners synchronously if spawning is synchronous.
    const spawned = spawn(loginSignal)
    const child = spawned instanceof Promise ? await spawned : spawned
    const closed = new Promise<void>((resolve) => child.once('close', resolve))
    const terminated = once(child, 'close').then((): never => {
      throw new Error(`${label} exited before completing sign-in.`)
    })
    child.stderr.resume()

    try {
      const acp = connectAcp(child, { label, exited: terminated })
      const initialized = await acp.initialize()
      if (!initialized.authMethods?.some(({ id }) => id === GOOGLE_ACP_AUTH_METHOD)) {
        throw new Error(`This version of ${label} cannot start Google sign-in.`)
      }

      try {
        await acp.authenticate({ methodId: GOOGLE_ACP_AUTH_METHOD })
        if (verify) await Promise.race([terminated, verify(acp)])
      } catch (error) {
        const requestError = acpRequestError(error)
        if (!requestError) throw error
        throw new Error(requestErrorMessage(requestError.message))
      }
    } finally {
      child.stdin.end()
      const forceKill = setTimeout(() => child.kill('SIGKILL'), 5_000)
      await closed
      clearTimeout(forceKill)
    }
  } catch (error) {
    if (signal?.aborted) throw new DOMException(`${label} sign-in canceled.`, 'AbortError')
    if (deadline.aborted) throw new Error(`${label} sign-in timed out. Start sign-in again.`)
    throw error
  }
}
