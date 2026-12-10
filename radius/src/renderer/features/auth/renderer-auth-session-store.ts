import {
  WORKOS_AUTH_LOGIN_COMPLETED_EVENT,
  WORKOS_AUTH_LOGIN_COMPLETED_STORAGE_KEY,
  type BrowserShellWorkOSAuthSession,
} from '@shared/workos-auth/contracts'

export const EMPTY_RENDERER_AUTH_SESSION: BrowserShellWorkOSAuthSession = {
  authenticated: false,
  user: null,
  expiresAt: null,
  sessionId: null,
  pendingEmailVerification: null,
}

const AUTH_SESSION_BOOTSTRAP_TIMEOUT_MS = 8_000

export interface RendererAuthSessionSnapshot {
  session: BrowserShellWorkOSAuthSession
  checking: boolean
  error: string | null
}

export interface RendererAuthSessionApi {
  clearTimeout: (handle: unknown) => void
  getSession: () => Promise<BrowserShellWorkOSAuthSession>
  markLoginCompleted: () => void
  onChanged: (listener: (session: BrowserShellWorkOSAuthSession) => void) => () => void
  report: (event: string, detail?: Record<string, unknown>) => void
  setTimeout: (callback: () => void, milliseconds: number) => unknown
}

function sessionsEqual(
  left: BrowserShellWorkOSAuthSession,
  right: BrowserShellWorkOSAuthSession,
): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

function createWindowRendererAuthSessionApi(): RendererAuthSessionApi {
  return {
    clearTimeout: (handle) => window.clearTimeout(handle as number),
    getSession: () => window.browserShell.auth.getSession(),
    markLoginCompleted: () => {
      try {
        window.sessionStorage.setItem(WORKOS_AUTH_LOGIN_COMPLETED_STORAGE_KEY, '1')
      } catch {
        // Session storage can be unavailable in unusual renderer states.
      }
      window.dispatchEvent(new CustomEvent(WORKOS_AUTH_LOGIN_COMPLETED_EVENT))
    },
    onChanged: (listener) => window.browserShell.auth.onChanged(listener),
    report: (event, detail = {}) => {
      try {
        console.info('[browser-shell:startup]', JSON.stringify({
          event,
          source: 'renderer:auth-session-store',
          at: new Date().toISOString(),
          performanceNowMs: Math.round(performance.now()),
          href: window.location.href,
          readyState: document.readyState,
          ...detail,
        }))
      } catch {
        console.info('[browser-shell:startup]', event, detail)
      }
    },
    setTimeout: (callback, milliseconds) => window.setTimeout(callback, milliseconds),
  }
}

/** Owns the host renderer's WorkOS session independently from React lifetime. */
export class RendererAuthSessionStore {
  private snapshot: RendererAuthSessionSnapshot = {
    session: EMPTY_RENDERER_AUTH_SESSION,
    checking: true,
    error: null,
  }
  private readonly listeners = new Set<() => void>()
  private started = false
  private requestGeneration = 0
  private eventRevision = 0
  private timeoutHandle: unknown = null
  private unsubscribeHost: (() => void) | null = null

  constructor(
    private readonly api: RendererAuthSessionApi = createWindowRendererAuthSessionApi(),
  ) {}

  readonly getSnapshot = (): RendererAuthSessionSnapshot => this.snapshot

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  start(): boolean {
    if (this.started) return false
    this.started = true
    const generation = ++this.requestGeneration
    const initialEventRevision = this.eventRevision
    const startedAt = performance.now()
    let settled = false
    let timedOut = false

    this.api.report('auth-session:get-session:start')
    this.unsubscribeHost = this.api.onChanged((session) => {
      if (!this.started) return
      this.eventRevision += 1
      this.api.report('auth-session:on-changed:event', {
        authenticated: session.authenticated,
        hasUser: Boolean(session.user),
        hasSessionId: Boolean(session.sessionId),
        expiresAt: session.expiresAt,
      })
      this.acceptSession(session)
      this.commit({ ...this.snapshot, checking: false })
    })

    this.timeoutHandle = this.api.setTimeout(() => {
      if (!this.started || settled || generation !== this.requestGeneration) return
      timedOut = true
      this.api.report('auth-session:get-session:timeout', {
        elapsedMs: Math.round(performance.now() - startedAt),
        timeoutMs: AUTH_SESSION_BOOTSTRAP_TIMEOUT_MS,
      })
      this.commit({
        session: EMPTY_RENDERER_AUTH_SESSION,
        checking: false,
        error: null,
      })
    }, AUTH_SESSION_BOOTSTRAP_TIMEOUT_MS)

    void Promise.resolve()
      .then(() => this.api.getSession())
      .then((session) => {
        this.api.report('auth-session:get-session:resolved', {
          elapsedMs: Math.round(performance.now() - startedAt),
          authenticated: session.authenticated,
          hasUser: Boolean(session.user),
          hasSessionId: Boolean(session.sessionId),
          expiresAt: session.expiresAt,
          timedOut,
        })
        if (
          this.started
          && generation === this.requestGeneration
          && initialEventRevision === this.eventRevision
        ) {
          this.acceptSession(session, { initial: true })
        }
      })
      .catch((error) => {
        this.api.report('auth-session:get-session:rejected', {
          elapsedMs: Math.round(performance.now() - startedAt),
          error: error instanceof Error
            ? { name: error.name, message: error.message, stack: error.stack }
            : { message: String(error) },
          timedOut,
        })
        if (!this.started || timedOut || generation !== this.requestGeneration) return
        this.commit({
          ...this.snapshot,
          error: error instanceof Error ? error.message : String(error),
        })
      })
      .finally(() => {
        settled = true
        if (this.timeoutHandle !== null) {
          this.api.clearTimeout(this.timeoutHandle)
          this.timeoutHandle = null
        }
        this.api.report('auth-session:get-session:finally', {
          elapsedMs: Math.round(performance.now() - startedAt),
          timedOut,
        })
        if (this.started && generation === this.requestGeneration) {
          this.commit({ ...this.snapshot, checking: false })
        }
      })
    return true
  }

  dispose(): boolean {
    if (!this.started) return false
    this.started = false
    this.requestGeneration += 1
    if (this.timeoutHandle !== null) {
      this.api.clearTimeout(this.timeoutHandle)
      this.timeoutHandle = null
    }
    this.unsubscribeHost?.()
    this.unsubscribeHost = null
    return true
  }

  readonly clearError = (): void => {
    if (this.snapshot.error === null) return
    this.commit({ ...this.snapshot, error: null })
  }

  readonly acceptSession = (
    session: BrowserShellWorkOSAuthSession,
    options: { initial?: boolean } = {},
  ): void => {
    const wasAuthenticated = this.snapshot.session.authenticated
    if (session.signInError) {
      if (!wasAuthenticated) {
        this.commit({ ...this.snapshot, checking: false, error: session.signInError })
      }
      return
    }

    const next = {
      session,
      checking: false,
      error: session.authenticated || session.pendingEmailVerification
        ? null
        : this.snapshot.error,
    }
    this.commit(next)
    if (!options.initial && !wasAuthenticated && session.authenticated) {
      this.api.markLoginCompleted()
    }
  }

  private commit(next: RendererAuthSessionSnapshot): void {
    if (
      this.snapshot.checking === next.checking
      && this.snapshot.error === next.error
      && sessionsEqual(this.snapshot.session, next.session)
    ) return
    this.snapshot = next
    for (const listener of this.listeners) listener()
  }
}

export const rendererAuthSessionStore = new RendererAuthSessionStore()

export function initializeWindowRendererAuthSession(): void {
  rendererAuthSessionStore.start()
}
