/**
 * Integration controller — port of Dia's `IntegrationController`. Each
 * integration is a versioned JS bundle that defines an async
 * `__runtimeMainFunction(params)`. The renderer evaluates it; the result
 * gets validated against a TS contract here in main.
 *
 * Integration errors carry one of NETWORK | VALIDATION | NOT_FOUND | PARSING
 * so the iteration skill's failure-signature table can route effectively.
 */

import { tabContextDebugLog } from '../debug-log.ts'
import { runContentFetch } from '../content-fetch-admission.ts'

export type IntegrationErrorCategory =
  | 'NETWORK'
  | 'VALIDATION'
  | 'NOT_FOUND'
  | 'PARSING'

export class IntegrationError extends Error {
  readonly category: IntegrationErrorCategory
  readonly context?: Record<string, unknown>
  constructor(category: IntegrationErrorCategory, message: string, context?: Record<string, unknown>) {
    super(message)
    this.name = 'IntegrationError'
    this.category = category
    this.context = context
  }
}

export interface IntegrationContext {
  url: string
  partition?: string
  /** Renderer-side JS executor; main passes through the IPC bridge. */
  evaluateInPage: <T = unknown>(
    js: string,
    options?: { timeoutMs?: number },
  ) => Promise<T>
  /** Main-side fetch (cookies inherited via Electron session). */
  fetchWithSession: typeof fetch
  /** Optional cookie header to send with credentialed fetches. */
  cookieHeader?: string
}

export interface Integration<TResponse = unknown> {
  /** Stable name (used in cache keys + telemetry). */
  name: string
  /** Bumped when the JS payload / contract changes. */
  version: number
  /** Lower = preferred when multiple integrations match. */
  match(url: string): number | undefined
  run(ctx: IntegrationContext): Promise<TResponse>
  /** Optional contract validator; throws `IntegrationError('VALIDATION', ...)` on shape mismatch. */
  validate?(response: unknown): TResponse
}

const integrations = new Map<string, Integration<unknown>>()

export function registerIntegration<T = unknown>(integration: Integration<T>): void {
  integrations.set(integration.name, integration as Integration<unknown>)
  tabContextDebugLog('[INT] registered', integration.name, 'v' + integration.version)
}

export function clearIntegrations(): void {
  integrations.clear()
}

export function listIntegrations(): readonly Integration<unknown>[] {
  return Array.from(integrations.values())
}

export function pickIntegration(url: string): Integration<unknown> | undefined {
  let best: { integration: Integration<unknown>; priority: number } | null = null
  for (const integration of integrations.values()) {
    const p = integration.match(url)
    if (p === undefined) continue
    if (!best || p > best.priority) best = { integration, priority: p }
  }
  return best?.integration
}

export async function runIntegration<T = unknown>(
  name: string,
  ctx: IntegrationContext,
): Promise<T> {
  return runContentFetch(() => runIntegrationReady<T>(name, ctx))
}

async function runIntegrationReady<T>(name: string, ctx: IntegrationContext): Promise<T> {
  const integration = integrations.get(name)
  if (!integration) {
    throw new IntegrationError('NOT_FOUND', `No integration registered with name=${name}`)
  }
  tabContextDebugLog('[INT] run', name, 'url=', ctx.url)
  const raw = await integration.run(ctx)
  if (integration.validate) {
    return integration.validate(raw) as T
  }
  return raw as T
}
