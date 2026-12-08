/**
 * Warm newtab surface protocol — opt-in Cmd+T experiment.
 *
 * The window session keeps ONE hidden, detached, already-navigated chat
 * surface per window (the singleton "warm surface"). The main-process Cmd+T
 * handler promotes the exact prepared WebContents directly through the
 * BrowserWindow native API:
 *
 *   window --('newtab:adopt' {adoptId})--> hidden chat page (while hidden)
 *   page: reset composer/conversation/scroll synchronously, then
 *   page --('newtab:adopt-ack' {adoptId})--> window
 *   main: atomically promote + activate the exact detached WebContents,
 *   window --('newtab:adopt-commit' {adoptId, browserTabId})--> page
 *   page: re-announce chat:command {type:'ready'} so the freshly installed
 *   chat bridge delivers identity/snapshot, then focus the editor.
 *
 * Managed windows use native document-fenced messaging and survive host
 * renderer reloads. The availability channels below remain only for legacy
 * unmanaged shells; managed windows ignore renderer-owned warm identities.
 *
 * The page ACK timeout belongs to hidden preparation, never the Cmd+T hot
 * path. Native promotion failure falls back synchronously to exactly one
 * immediate-load newtab create.
 */

/** Renderer -> main: warm surface availability for the sending window. */
export const WARM_NEWTAB_AVAILABILITY_CHANNEL = 'browser-shell:warm-newtab:availability'

/**
 * Renderer -> main (sync): retire any prepared surface and publish the exact
 * presentation seed that the next native Cmd+T must consume.
 */
export const WARM_NEWTAB_STAGE_PRESENTATION_SEED_CHANNEL =
  'browser-shell:warm-newtab:stage-presentation-seed'

/** Main -> shell renderer: native promotion failed; discard this warm record. */
export const WARM_NEWTAB_PROMOTION_REJECTED_CHANNEL = 'browser-shell:warm-newtab:promotion-rejected'

/** Main -> shell renderer: a Cmd+T burst now owns the interaction window. */
export const WARM_NEWTAB_BURST_STARTED_CHANNEL = 'browser-shell:warm-newtab:burst-started'

/** Main -> shell renderer: the native repeat-tab burst no longer owns the UI thread. */
export const WARM_NEWTAB_BURST_SETTLED_CHANNEL = 'browser-shell:warm-newtab:burst-settled'

/** Shell -> chat page: reset state + rebind identity before adoption. */
export const WARM_NEWTAB_PAGE_ADOPT_CHANNEL = 'newtab:adopt'

/** Chat page -> shell: reset applied, safe to present. */
export const WARM_NEWTAB_PAGE_ADOPT_ACK_CHANNEL = 'newtab:adopt-ack'

/** Shell -> chat page: adoption committed; re-announce ready + take focus. */
export const WARM_NEWTAB_PAGE_ADOPT_COMMIT_CHANNEL = 'newtab:adopt-commit'

/**
 * The warm surface is disabled by default. Set this to '1' to force-disable it
 * even when the opt-in flag is present.
 */
export const WARM_NEWTAB_SURFACE_DISABLE_ENV = 'RADIUS_DISABLE_WARM_NEWTAB_SURFACE'

/** Set to '1' to opt into the experimental warm surface keeper. */
export const WARM_NEWTAB_SURFACE_ENABLE_ENV = 'RADIUS_ENABLE_WARM_NEWTAB_SURFACE'

/** Handshake budget: past this the shell falls back to the cold path. */
export const WARM_NEWTAB_ADOPT_ACK_TIMEOUT_MS = 100

export interface WarmNewtabAvailabilityPayload {
  ready: boolean
  webContentsId?: number
  presentationSeed?: NewtabPresentationSeed
}

export interface WarmNewtabStagePresentationSeedPayload {
  presentationSeed: NewtabPresentationSeed
}

export interface WarmNewtabPromotionRejectedPayload {
  webContentsId: number
}

export interface WarmNewtabBurstStartedPayload {
  requestId: string
}

export interface WarmNewtabBurstSettledPayload {
  requestId: string
}

export interface WarmNewtabPageAdoptPayload {
  adoptId: string
}

export interface WarmNewtabPageAdoptAckPayload {
  adoptId: string
}

export interface WarmNewtabPageAdoptCommitPayload {
  adoptId: string
  browserTabId: number
}

export function isWarmNewtabSurfaceDisabled(
  env?: Record<string, string | undefined>,
): boolean {
  const resolved = env ?? (typeof process !== 'undefined' ? process.env : undefined)
  if (resolved?.[WARM_NEWTAB_SURFACE_DISABLE_ENV] === '1') return true
  return resolved?.[WARM_NEWTAB_SURFACE_ENABLE_ENV] !== '1'
}
import type { NewtabPresentationSeed } from '@shared/internal-pages/newtab-presentation-seed'
