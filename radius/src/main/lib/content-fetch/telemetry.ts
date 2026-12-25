/**
 * Telemetry namespace for the tab-context pipeline. Mirrors Dia's
 * `inspector.tab-context.*` shape so dashboards / alerts written
 * against Dia data carry over with minimal renames.
 *
 * The actual emit goes through a caller-supplied sink; main wires it to
 * the existing browser-shell telemetry pipe at boot.
 */

export type TelemetryEventName =
  | 'inspector.tab-context.fetch'
  | 'inspector.tab-context.scrape'
  | 'inspector.tab-context.cache_hit'
  | 'inspector.tab-context.cache_miss'
  | 'inspector.tab-context.prefetch.enqueue'
  | 'inspector.tab-context.prefetch.complete'
  | 'inspector.tab-context.ocr.timeout'
  | 'inspector.tab-context.ocr.success'
  | 'inspector.tab-context.ocr.memory_pressure_abort'
  | 'inspector.tab-context.tokenizer.budget'
  | 'inspector.tab-context.error.contentAccessedMoreThanOnceWithRefreshModeNone'
  | 'inspector.tab-context.error.excessiveHTMLPayload'
  | 'inspector.tab-context.error.tabClosedDuringFetch'

export interface TelemetryEvent {
  name: TelemetryEventName
  attributes?: Record<string, string | number | boolean | null | undefined>
  /** When the event occurred. Defaults to Date.now(). */
  ts?: number
}

export type TelemetrySink = (event: TelemetryEvent) => void

import { tabContextDebugLog } from './debug-log.ts'

/**
 * Default sink: no-op unless explicitly opted in via `TAB_CONTEXT_DEBUG=1` and
 * `TAB_CONTEXT_LIVE_LOG`. Production wiring overrides this via `setTelemetrySink`.
 */
const debugLogSink: TelemetrySink = (event) => {
  tabContextDebugLog(
    '[TELEMETRY]',
    event.name,
    event.attributes ? JSON.stringify(event.attributes) : '',
  )
}

let sink: TelemetrySink = debugLogSink

export function setTelemetrySink(next: TelemetrySink): void {
  sink = next
}

/**
 * Reset the sink to the default debug-log writer. Tests use this in
 * teardown so they don't leak captured-event arrays across files.
 */
export function resetTelemetrySink(): void {
  sink = debugLogSink
}

export function emitTelemetry(event: TelemetryEvent): void {
  sink({ ...event, ts: event.ts ?? Date.now() })
}

/* Convenience emitters used inside the pipeline. */

export function emitFetch(attrs: TelemetryEvent['attributes']): void {
  emitTelemetry({ name: 'inspector.tab-context.fetch', attributes: attrs })
}

export function emitCacheHit(attrs: TelemetryEvent['attributes']): void {
  emitTelemetry({ name: 'inspector.tab-context.cache_hit', attributes: attrs })
}

export function emitCacheMiss(attrs: TelemetryEvent['attributes']): void {
  emitTelemetry({ name: 'inspector.tab-context.cache_miss', attributes: attrs })
}
