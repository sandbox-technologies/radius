import { chatCreationSeed } from './creation-bootstrap'
// Establish subscriptions and focus as soon as the page bridge is available.
import '@renderer/shared/styles/browser-shell.css'

import {
  hasInitialChatComposerFocus,
  parseChatPageUrl,
  parseSubagentPageUrl,
  stripInitialChatComposerFocus,
} from '@shared/chat/chat-url'
import {
  cacheNewtabPresentationSeed,
  clearStagedNewtabPresentationSeed,
  readCachedNewtabPresentationSeed,
  readStagedNewtabPresentationSeed,
  readNewtabPresentationSeedFromUrl,
  selectNewtabPresentationSeed,
  stripNewtabPresentationSeedFromUrl,
  type NewtabPresentationSeed,
} from '@shared/internal-pages/newtab-presentation-seed'
import { applyInternalPagePrivateState } from '@renderer/lib/internal-pages/theme'
import { readChatRuntimePresentation } from '@shared/chat/chat-runtime-presentation-memory'
import type { ChatBootRuntime } from './chat-boot-runtime'

import { installRadiusCoreSurfaceBrowserShellShim } from '@renderer/features/radius-core-surfaces/browser-shell-shim'
import { chatBootstrapSnapshot } from './bootstrap-snapshot'
import { chatPageContextBootstrap } from './page-context-bootstrap'
import { internalPageLoadingMarkup } from '../shared/loading-placeholder'
import { bindConversation } from './conversation-store'
import { captureInitialInput } from './initial-input'

type ChatBootErrorEntry = {
  message: string
  stack?: string
  source: 'error' | 'unhandledrejection'
  timestamp: number
}

// Buffered for `main.tsx` to flush into Sentry after initSentryRenderer().
const bootErrors: ChatBootErrorEntry[] = []
;(window as Window & { __radiusChatBootErrors?: ChatBootErrorEntry[] }).__radiusChatBootErrors = bootErrors

function recordBootError(entry: ChatBootErrorEntry): void {
  if (bootErrors.length >= 20) return
  bootErrors.push(entry)
}

window.addEventListener('error', (event) => {
  recordBootError({
    message: event.message || String(event.error ?? 'Unknown boot error'),
    stack: event.error instanceof Error ? event.error.stack : undefined,
    source: 'error',
    timestamp: Date.now(),
  })
})

window.addEventListener('unhandledrejection', (event) => {
  const reason: unknown = event.reason
  recordBootError({
    message: reason instanceof Error ? reason.message : String(reason),
    stack: reason instanceof Error ? reason.stack : undefined,
    source: 'unhandledrejection',
    timestamp: Date.now(),
  })
})

// Scope the page-level CSS variables before the shell paints (main.tsx sets
// this again; both are idempotent).
document.documentElement.dataset.page = 'chat'

let presentationSeedStorage: Storage | null = null
try {
  presentationSeedStorage = window.localStorage
} catch {
  presentationSeedStorage = null
}

const anyUrlPresentationSeed = readNewtabPresentationSeedFromUrl(window.location.href)
// A tab-scoped seed is this chat's own runtime. It must not take part in the
// shared new-chat default below, which is cached for the next new tab.
const tabScopedUrlSeed = anyUrlPresentationSeed?.runtime.scope === 'tab' ? anyUrlPresentationSeed : null
const urlPresentationSeed = tabScopedUrlSeed ? null : anyUrlPresentationSeed
const initialComposerFocus = hasInitialChatComposerFocus(window.location.href)
const stagedPresentationSeed = readStagedNewtabPresentationSeed(
  presentationSeedStorage,
  { profileId: urlPresentationSeed?.profile.id },
)
const cachedPresentationSeed = readCachedNewtabPresentationSeed(presentationSeedStorage)
const inheritedRuntimeSeed = chatCreationSeed?.runtimeInherited === true && urlPresentationSeed !== null
const selectedPresentationSeed = inheritedRuntimeSeed
  ? { seed: urlPresentationSeed, source: 'url' as const }
  : selectNewtabPresentationSeed({
  urlSeed: urlPresentationSeed,
  stagedSeed: stagedPresentationSeed,
  cachedSeed: cachedPresentationSeed,
})
// With nothing shared to fall back on, the tab's own seed still supplies the profile.
const presentationSeed = selectedPresentationSeed.seed ?? tabScopedUrlSeed
if (!inheritedRuntimeSeed && stagedPresentationSeed && selectedPresentationSeed.source === 'url') {
  clearStagedNewtabPresentationSeed(presentationSeedStorage, stagedPresentationSeed.generation)
}
if (presentationSeed && !inheritedRuntimeSeed && presentationSeed !== tabScopedUrlSeed) {
  cacheNewtabPresentationSeed(presentationSeedStorage, presentationSeed)
}
;(window as Window & { __radiusNewtabPresentationSeed?: NewtabPresentationSeed })
  .__radiusNewtabPresentationSeed = presentationSeed ?? undefined
// An existing chat repaints the runtime it last presented. The seed above is
// the shared new-chat default: restored tabs are born from it (or from the
// cache) before their host can report the chat's own model.
const bootChatId = parseChatPageUrl(window.location.href)
const chatBootRuntime: ChatBootRuntime | null = (() => {
  // The host knows this chat's runtime now; what the page remembers may be older.
  if (tabScopedUrlSeed) return { chatId: bootChatId, runtime: tabScopedUrlSeed.runtime }
  if (!bootChatId || inheritedRuntimeSeed) return null
  const runtime = readChatRuntimePresentation(presentationSeedStorage, bootChatId)
  return runtime ? { chatId: bootChatId, runtime } : null
})()
;(window as Window & { __radiusChatBootRuntime?: ChatBootRuntime })
  .__radiusChatBootRuntime = chatBootRuntime ?? undefined
applyInternalPagePrivateState(presentationSeed?.profile.offTheRecord === true)

if (anyUrlPresentationSeed || initialComposerFocus) {
  const cleanUrl = stripInitialChatComposerFocus(
    stripNewtabPresentationSeedFromUrl(window.location.href),
  )
  if (cleanUrl !== window.location.href) {
    try {
      window.history.replaceState(window.history.state, '', cleanUrl)
    } catch {
      // The presentation seed is already cached; URL cleanup is cosmetic.
    }
  }
}

const isSubagentPage = parseSubagentPageUrl(window.location.href) !== null
const benchmark = new URLSearchParams(window.location.search)
if (!isSubagentPage && benchmark.get('benchmark') !== 'render' && benchmark.get('chatRenderBenchmark') !== '1') {
  // The first React commit replaces this data-free loading state. Keep the
  // native early-input buffer separate so replacing #app cannot discard it.
  const root = document.getElementById('app')
  if (bootChatId && !chatPageContextBootstrap.read().fresh && root && !root.hasChildNodes()) {
    root.innerHTML = internalPageLoadingMarkup('chat')
  }
  captureInitialInput(initialComposerFocus)
}
installRadiusCoreSurfaceBrowserShellShim()
// A restored document already knows the route. Start its read alongside
// the host metadata handshake and the React import. The host enforces scope.
if (bootChatId && !isSubagentPage) bindConversation(bootChatId)
chatBootstrapSnapshot.subscribe(snapshot => bindConversation(snapshot.route.chatId))

const connectBootstrapSnapshot = () => chatBootstrapSnapshot.connect(
  window.contentViewPage,
  parseChatPageUrl(window.location.href),
  presentationSeed?.generation ?? null,
)
if (!isSubagentPage) {
  window.addEventListener('electron-contentview-page-ready', connectBootstrapSnapshot, { once: true })
  connectBootstrapSnapshot()
}

void import('./main').catch(error => {
  console.error('[radius-chat] failed to load the chat app module', error)
})
