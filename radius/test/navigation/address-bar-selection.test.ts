import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const repoRoot = resolve(import.meta.dirname, '../..')

function readAddressBarSource(): string {
  return readFileSync(
    resolve(repoRoot, 'src/renderer/features/navigation/components/address-bar.tsx'),
    'utf8',
  )
}

function readAddressBarOverlaysSource(): string {
  return readFileSync(
    resolve(repoRoot, 'src/renderer/features/navigation/components/address-bar-overlays.tsx'),
    'utf8',
  )
}

function readOmniboxSessionControllerSource(): string {
  return readSource(
    'src/renderer/features/navigation/services/renderer-omnibox-session-controller.ts',
  )
}

function readOmniboxWindowControllerSource(): string {
  return readSource(
    'src/renderer/features/navigation/services/renderer-omnibox-window-controller.ts',
  )
}

function readBrowserTopBarSource(): string {
  return readSource('src/renderer/features/shell/components/browser-top-bar.tsx')
}

function readOmnibarContractsSource(): string {
  return readFileSync(
    resolve(repoRoot, 'src/shared/omnibar-overlay/contracts.ts'),
    'utf8',
  )
}

function readNativeBridgeSource(): string {
  return readFileSync(
    resolve(repoRoot, 'src/main/features/navigation/native-omnibar-overlay-bridge.ts'),
    'utf8',
  )
}

function readSource(relativePath: string): string {
  const source = readFileSync(resolve(repoRoot, relativePath), 'utf8')
  // Compatibility modules re-export the actual framework-independent policy.
  // Assert the adapter wiring and the implementation it exports together.
  const exports = new Set([...source.matchAll(/^export .* from '(@shared\/[^']+)'/gm)].map(match => match[1]))
  return source + [...exports].map(specifier => readSource('src/shared/' + specifier.slice(8).replace(/\.ts$/, '') + '.ts')).join('\n')
}

function readNativeOverlaySource(): string {
  return readFileSync(
    resolve(repoRoot, 'native/macos-omnibar-overlay/src/omnibar_overlay_bridge.mm'),
    'utf8',
  )
}

function readFindInPageServiceSource(): string {
  return readFileSync(
    resolve(repoRoot, 'src/renderer/features/find-in-page/renderer-find-in-page-service.ts'),
    'utf8',
  )
}

function readNativeFindInPageSource(): string {
  return readFileSync(
    resolve(repoRoot, 'native/macos-find-in-page/src/find_in_page_bridge.mm'),
    'utf8',
  )
}

test('address bar loading fill advances from the left edge as a masked background layer', () => {
  const source = readAddressBarSource()

  assert.match(source, /className="pointer-events-none absolute inset-0 z-0"/)
  assert.match(source, /Math\.max\(loadingBarState\.progress, normalizedLoadProgress\)/)
  assert.match(source, /nextLoadingBarState\.progress = shouldComplete \? 1 : loadingBarState\.progress/)
  assert.match(source, /key=\{`loading-\$\{loadingBarState\.runId\}`\}/)
  assert.match(source, /LOADING_BAR_COMPLETE_HIDE_DELAY_MS/)
  assert.match(source, /transformOrigin: 'left center'/)
  assert.match(source, /animate=\{\{ scaleX: loadingBarState\.progress \}\}/)
  assert.match(source, /LOADING_BAR_MAX_LOADING_PROGRESS/)
  assert.match(source, /maskImage: 'linear-gradient\(90deg, #000 0%, #000 calc\(100% - 72px\), transparent 100%\)'/)
  assert.match(source, /WebkitMaskImage:/)
  assert.match(source, /boxShadow:\s*'inset 0 -1\.5px 0 color-mix/)
  assert.match(source, /return \{\s*\.\.\.current,\s*visible: false,\s*completing: false,\s*\}/)
  assert.doesNotMatch(source, /animate=\{\{ width:/)
  assert.doesNotMatch(source, /shouldShrinkLoadingBar/)
})

test('address bar surface stays transparent until hover', () => {
  const source = readAddressBarSource()

  assert.match(source, /'--address-bar-hover-bg': 'var\(--browser-chrome-hover-bg\)'/)
  assert.match(source, /const addressBarBackgroundClass = addressBarVisuallyHovered/)
  assert.match(source, /: 'bg-transparent group-hover:bg-\[var\(--address-bar-hover-bg\)\]'/)
  assert.doesNotMatch(source, /bg-\[var\(--theme-surface-input\)\] group-hover:bg-\[var\(--address-bar-hover-bg\)\]/)
  assert.doesNotMatch(source, /backgroundColor:\s*['"]color-mix\(in srgb, var\(--theme-surface-input\)/)
})

test('the fallback address bar always renders its DOM presentation', () => {
  const source = readAddressBarSource()

  assert.match(source, /<LazyMotion features=\{domAnimation\}>/)
  assert.match(source, /<div className="pointer-events-none absolute inset-0 z-10 overflow-hidden">/)
  assert.match(source, /<input/)
  assert.match(source, /placeholder=\{isBlankUrl\(url\) \? 'Search or enter URL' : ''\}/)
  assert.match(source, /tabIndex=\{isPagePopupChrome \? -1 : undefined\}/)
  assert.doesNotMatch(source, /nativeOmniboxActivation|data-native-address-bar-surface/)
})

test('the fallback top bar has no native pane-store or spacer branches', () => {
  const browserTopBar = readBrowserTopBarSource()

  assert.doesNotMatch(browserTopBar, /nativeSinglePaneLayoutStore|nativeSplitPaneToolbarStore/)
  assert.doesNotMatch(browserTopBar, /data-native-(?:leading-navigation|extension-toolbar|terminal-action|diff-action|chat-action|close-split-control)/)
})

test('the fallback top bar does not render a side-chat button or placeholder', () => {
  const source = readBrowserTopBarSource()

  assert.doesNotMatch(source, /onToggleChatPanel|<Tooltip title="Open chat">/)
  assert.doesNotMatch(source, /nativeChatToolbar|data-native-chat-action-spacer/)
})

test('the fallback address bar renders the interactive bookmark control without a native slot', () => {
  const source = readAddressBarSource()

  assert.match(source, /showBookmarkAction && bookmark \? \(\s*<BookmarkButton/)
  assert.doesNotMatch(source, /nativeBookmarkControlEnabled|data-native-bookmark-control-anchor/)
})

test('the fallback address bar renders the interactive site control without a native slot', () => {
  const source = readAddressBarSource()

  assert.match(source, /!isPagePopupChrome && siteMenuAvailable && \(\s*<SiteMenuTriggerButton/)
  assert.doesNotMatch(source, /nativeSiteControlEnabled|data-native-site-control-anchor/)
})

test('address bar collapsed text reserves descender line-height', () => {
  const source = readAddressBarOverlaysSource()

  assert.match(source, /text-\[13px\] font-normal leading-\[17px\]/)
  assert.doesNotMatch(source, /text-\[13px\] font-normal leading-none/)
})

test('native omnibar input font matches collapsed address bar text size', () => {
  const addressBarOverlays = readAddressBarOverlaysSource()
  const nativeOmnibarOverlay = readNativeOverlaySource()

  assert.match(addressBarOverlays, /text-\[13px\] font-normal/)
  assert.match(nativeOmnibarOverlay, /kOmnibarInputFontSize = 13\.0;/)
  assert.match(nativeOmnibarOverlay, /self\.textField\.font = \[NSFont systemFontOfSize:kOmnibarInputFontSize weight:NSFontWeightRegular\]/)
  assert.match(nativeOmnibarOverlay, /self\.scopeLabel\.font = \[NSFont systemFontOfSize:kOmnibarInputFontSize weight:NSFontWeightRegular\]/)
  assert.doesNotMatch(nativeOmnibarOverlay, /kOmnibarInputFontSize = 15\.0;/)
})

test('native omnibar reasserts text field focus after show', () => {
  const nativeOmnibarOverlay = readNativeOverlaySource()

  assert.match(nativeOmnibarOverlay, /- \(void\)focusTextFieldAfterShow \{[\s\S]*\[self\.panel makeKeyAndOrderFront:nil\];[\s\S]*if \(!\[self\.panel makeFirstResponder:self\.textField\]\) \{[\s\S]*\[self selectInitialEditorText\];[\s\S]*\[self placeCaretAtInitialSelection\];/)
  assert.match(nativeOmnibarOverlay, /\[self focusTextFieldAfterShow\];\s*dispatch_async\(dispatch_get_main_queue\(\), \^\{\s*BSOmnibarOverlay\* strongSelf = weakSelf;[\s\S]*\[strongSelf focusTextFieldAfterShow\];\s*\}\);/)
  assert.match(nativeOmnibarOverlay, /- \(void\)windowDidResignKey:\(NSNotification\*\)notification \{[\s\S]*NSApp\.keyWindow == strongSelf\.parentWindow[\s\S]*\[strongSelf focusTextFieldAfterShow\];/)
})

test('native omnibar recommendations use the same regular 13pt typography', () => {
  const nativeOmnibarOverlay = readNativeOverlaySource()

  assert.match(nativeOmnibarOverlay, /kOmnibarSuggestionFontSize = kOmnibarInputFontSize;/)
  assert.match(nativeOmnibarOverlay, /_titleLabel\.font = \[NSFont systemFontOfSize:kOmnibarSuggestionFontSize weight:NSFontWeightRegular\]/)
  assert.match(nativeOmnibarOverlay, /NSFont\* titleRegularFont = \[NSFont systemFontOfSize:kOmnibarSuggestionFontSize weight:NSFontWeightRegular\]/)
  assert.match(nativeOmnibarOverlay, /NSFont\* titleMatchFont = titleRegularFont;/)
  assert.match(nativeOmnibarOverlay, /NSFontAttributeName: \[NSFont systemFontOfSize:kOmnibarSuggestionFontSize weight:NSFontWeightRegular\]/)
  assert.doesNotMatch(nativeOmnibarOverlay, /titleBoldFont/)
  assert.doesNotMatch(nativeOmnibarOverlay, /NSFontWeightSemibold/)
})

test('address bar routes focus to native omnibar instead of React editing', () => {
  const source = readAddressBarSource()
  const controller = readOmniboxSessionControllerSource()
  const windowController = readOmniboxWindowControllerSource()
  const interaction = readSource(
    'src/renderer/features/navigation/services/renderer-omnibox-interaction-service.ts',
  )

  assert.match(source, /getWindowRendererOmniboxWindowController\(\)/)
  assert.match(source, /nativeOmniboxWindowController\.update\(nativeOmniboxSurfaceOwner/)
  assert.match(source, /nativeOmniboxWindowController\.activateSurface\(nativeOmniboxSurfaceOwner\)/)
  assert.match(windowController, /selectInitialText: true/)
  assert.match(windowController, /return await this\.interaction\.run\(\{/)
  assert.match(windowController, /isMainOwnedWindow\(\)/)
  assert.match(windowController, /getMainWindowClient\(\)\.execute/)
  assert.match(windowController, /getWindowRendererOmniboxSessionController\(\)/)
  assert.match(controller, /let windowRendererOmniboxSessionController:/)
  assert.doesNotMatch(source, /new RendererOmniboxSessionController/)
  assert.doesNotMatch(source, /rendererOmniboxInteractionService/)
  assert.doesNotMatch(source, /RendererOmniboxFocusedSessionActivationLease/)
  assert.match(interaction, /const unsubscribeInput = options\.subscribeInput/)
  assert.match(interaction, /const overlayResponse = options\.showOverlay\(showRequest\)/)
  assert.match(interaction, /options\.finishPrompt\(promptId, restorePageFocus\)/)
  assert.match(windowController, /onOmnibarOverlayInput/)
  assert.doesNotMatch(source, /initialSelectionStartForClientX/)
  assert.doesNotMatch(source, /initialPointerClientX/)
  assert.doesNotMatch(source, /selectInitialText: false/)
  assert.doesNotMatch(source, /setIsEditing\(true\)/)
  assert.doesNotMatch(source, /<SuggestionsDropdown/)
})

test('address bar keeps collapsed React input read-only because editing is native', () => {
  const source = readAddressBarSource()

  assert.match(source, /readOnly/)
  assert.doesNotMatch(source, /onChange=\{handleChange\}/)
  assert.doesNotMatch(source, /onKeyDown=\{handleKeyDown\}/)
  assert.doesNotMatch(source, /setSelectionRange/)
})

test('address bar does not portal a non-native suggestions dropdown', () => {
  const source = readAddressBarSource()

  assert.doesNotMatch(source, /createPortal/)
  assert.doesNotMatch(source, /SuggestionsDropdown/)
})

test('address bar sends up to eight WebContents omnibox suggestions to native overlay (Chrome parity)', () => {
  const source = readAddressBarSource()
  const controller = readOmniboxSessionControllerSource()
  const queryState = readSource(
    'src/renderer/features/navigation/services/renderer-omnibox-query-state-service.ts',
  )
  const mapper = readSource(
    'src/renderer/features/navigation/services/renderer-omnibox-result-mapper.ts',
  )
  const submission = readSource(
    'src/renderer/features/navigation/services/renderer-omnibox-submission-service.ts',
  )
  const presentation = readSource(
    'src/renderer/features/navigation/services/renderer-omnibox-presentation-service.ts',
  )

  assert.match(source, /webContents\?: WebContentsHandle \| null/)
  // Chromium desktop result sets carry eight matches: the default plus seven.
  assert.match(mapper, /MAX_NATIVE_OMNIBOX_SUGGESTION_ROWS = 8/)
  assert.match(controller, /maxResults: MAX_OMNIBAR_SUGGESTION_ROWS/)
  assert.match(queryState, /preferKeyword/)
  assert.match(queryState, /allowExactKeywordMatch: true/)
  assert.match(queryState, /waitForDone: focusType === 'zero-suggest'/)
  assert.match(presentation, /updateOverlay: \(request\) => window\.browserShell\.updateOmnibarOverlay\(request\)/)
  assert.match(queryState, /activeSuggestRequestIdValue/)
  assert.match(submission, /recordSelection/)
  assert.match(mapper, /destinationUrl/)
  assert.match(controller, /response\.action === 'chat'/)
})

test('empty omnibar stops typed queries and uses only supplied defaults and native suggested sites', () => {
  const controller = readOmniboxSessionControllerSource()
  const presentation = readSource(
    'src/renderer/features/navigation/services/renderer-omnibox-presentation-service.ts',
  )

  assert.match(presentation, /isBlankUrl\(options\.url\) \|\| isNewtabUrl\(options\.url\) \|\| opensAsEmptyChatInput/)
  assert.match(controller, /if \(!trimmed\) \{\s*return this\.loadSuggestedSites\(active, input, inputVersion\)/)
  assert.match(
    controller,
    /if \(!transition\.trimmedInput\) \{\s*this\.stopBrowserQueries\(active\.webContents\)\s*const defaults = \[\.\.\.\(active\.defaultActions \?\? \[\]\), \.\.\.\(active\.suggestedSites \?\? \[\]\)\]/,
  )
  assert.match(controller, /this\.dependencies\.queryState\.storeSuggestions\(defaults\)/)
  assert.match(controller, /this\.updateOverlay\(active\.promptId, defaults, \{\s*selection: null,\s*defaultIndex: null/)
  assert.match(presentation, /placeholder: opensAsEmptyInput \? '' : 'Search or enter URL'/)
})

test('chat pages open the native omnibar with empty input instead of the chat title', () => {
  const presentation = readSource(
    'src/renderer/features/navigation/services/renderer-omnibox-presentation-service.ts',
  )

  assert.match(presentation, /import \{ isChatPageUrl \} from '@shared\/chat\/chat-url'/)
  assert.match(presentation, /const opensAsEmptyChatInput = isChatPageUrl\(options\.url\)/)
  assert.match(presentation, /const rawInitialValue = opensAsEmptyInput \? '' : options\.url/)
  assert.match(presentation, /const friendlyInitialValue = opensAsEmptyChatInput \|\| hasDocumentUrl\s*\? '' : options\.addressBarDisplayValue/)
  assert.match(presentation, /const initialValue = friendlyInitialValue \|\| rawInitialValue/)
  assert.match(presentation, /const isShowingFriendlyUrlValue = Boolean\(/)
})

test('address bar keeps a typed search fallback while native suggestions load', () => {
  const controller = readOmniboxSessionControllerSource()
  const queryState = readSource(
    'src/renderer/features/navigation/services/renderer-omnibox-query-state-service.ts',
  )
  const mapper = readSource(
    'src/renderer/features/navigation/services/renderer-omnibox-result-mapper.ts',
  )
  const presentation = readSource(
    'src/renderer/features/navigation/services/renderer-omnibox-presentation-service.ts',
  )

  assert.match(queryState, /searchDescriptionValue = 'Google Search'/)
  assert.match(controller, /this\.dependencies\.queryState\.searchDescription/)
  assert.match(presentation, /typed-search/)
  assert.match(presentation, /lastPayloadSignature/)
  assert.match(presentation, /overlayPayloadSignature/)
  assert.match(mapper, /buildTypedSearchFallback/)
  assert.match(mapper, /suggestions\.length > 0/)
  assert.match(mapper, /dedupeSearchSuggestions\(suggestions\)/)
  assert.match(controller, /preventInlineAutocomplete: event\.preventInlineAutocomplete === true/)
  assert.doesNotMatch(controller, /shouldReplaceWithTypedPrimer/)
})

test('address bar drains queued native input before executing search submit', () => {
  const controller = readOmniboxSessionControllerSource()
  const submission = readSource(
    'src/renderer/features/navigation/services/renderer-omnibox-submission-service.ts',
  )
  const nativeOverlay = readNativeOverlaySource()

  assert.match(controller, /drainQueuedInputEvents: \(\) => \{/)
  assert.match(controller, /this\.dependencies\.submission\.submit\(\{/)
  assert.match(controller, /drainQueuedInputEvents: this\.host\.drainQueuedInputEvents/)
  assert.match(controller, /readLatestInput: \(\) => this\.dependencies\.queryState\.input/)
  assert.match(submission, /await options\.ports\.drainQueuedInputEvents\(\)/)
  assert.match(submission, /const latestInput = options\.ports\.readLatestInput\(\)\.trim\(\)/)
  assert.match(submission, /shouldPreferLatestInput/)
  assert.match(submission, /selected = \{ suggestion: undefined, index: -1 \}/)
  assert.match(submission, /extractSearchTermsFromUrl\(params\.submittedValue\)/)
  assert.match(submission, /isLikelyStalePrefix\(candidate, latestInput\)/)
  assert.match(nativeOverlay, /ShouldSubmitCurrentValueInsteadOfSearchSuggestion/)
  assert.match(nativeOverlay, /IsLikelyStaleOmnibarPrefix\(candidate, currentValue\)/)
  assert.match(nativeOverlay, /!ShouldSubmitCurrentValueInsteadOfSearchSuggestion\(suggestion, value, target\)/)
})

test('address bar can consume streaming native omnibox session batches', () => {
  const controller = readOmniboxSessionControllerSource()
  const queryState = readSource(
    'src/renderer/features/navigation/services/renderer-omnibox-query-state-service.ts',
  )
  const transport = readSource(
    'src/renderer/features/navigation/services/renderer-omnibox-chromium-session-service.ts',
  )

  assert.match(transport, /startSession\?:/)
  assert.match(transport, /updateSessionInput\?:/)
  assert.match(transport, /onResultChanged\?:/)
  assert.match(transport, /stopSession\?:/)
  assert.match(transport, /closeSession\?:/)
  assert.match(controller, /private startChromiumSession/)
  assert.match(controller, /this\.dependencies\.chromium\.start\(\{/)
  assert.match(controller, /onResult: \(event, sessionId\) => this\.handleChromiumResult\(active, event\.result, sessionId\)/)
  assert.match(controller, /onStarted: \(\) => \{\s*this\.dependencies\.queryState\.resetBatchGate\(\)/)
  assert.match(queryState, /noteBatchReceived\(input: string, sequence: number \| null\)/)
  assert.match(queryState, /shouldApplyBatch\(input: string, sequence: number \| null\)/)
  assert.match(controller, /usesStreamingSession/)
  assert.match(controller, /address-bar\.session\.result/)
  assert.match(controller, /preserveNativeAuthority/)
  assert.match(controller, /overlaySelectionFromSessionResult\(result\.selection, next\)/)
  assert.match(controller, /defaultIndexFromSessionResult\(result\.defaultIndex\)/)
  assert.match(controller, /this\.startChromiumSession\(active, transition\.input\)/)
  assert.match(controller, /!usesStreamingSession/)
})

test('address bar does not synthesize typed-search fallback in native session path', () => {
  const controller = readOmniboxSessionControllerSource()
  const presentation = readSource(
    'src/renderer/features/navigation/services/renderer-omnibox-presentation-service.ts',
  )
  const suggestionsBlock = presentation.slice(
    presentation.indexOf('const suggestions = currentPageSuggestions.length > 0'),
    presentation.indexOf('return {', presentation.indexOf('const suggestions = currentPageSuggestions.length > 0')),
  )
  const inputHandlerBlock = controller.slice(
    controller.indexOf('if (this.updateChromiumInput(active, transition.input'),
    controller.indexOf('const fallbackSuggestions = this.dependencies.queryState.applyKeywordScopePrimer', controller.indexOf('if (this.updateChromiumInput(active, transition.input')),
  )

  assert.match(suggestionsBlock, /canUseStreamingSession\s*\?\s*\[\]/)
  assert.match(inputHandlerBlock, /if \(this\.updateChromiumInput\(active, transition\.input/)
  assert.match(inputHandlerBlock, /if \(this\.startChromiumSession\(active, transition\.input\)\)/)
  assert.doesNotMatch(inputHandlerBlock, /buildTypedSearchFallback/)
})

test('address bar forwards rich native omnibox metadata and opens selected rows natively', () => {
  const controller = readOmniboxSessionControllerSource()
  const transport = readSource(
    'src/renderer/features/navigation/services/renderer-omnibox-chromium-session-service.ts',
  )
  const mapper = readSource(
    'src/renderer/features/navigation/services/renderer-omnibox-result-mapper.ts',
  )
  const submission = readSource(
    'src/renderer/features/navigation/services/renderer-omnibox-submission-service.ts',
  )

  assert.match(transport, /provider\?: string/)
  assert.match(transport, /providerDone\?: boolean/)
  assert.match(transport, /fromPrevious\?: boolean/)
  assert.match(transport, /session\?: OmnibarSuggestionSessionState/)
  assert.match(transport, /hasTabMatch\?: boolean/)
  assert.match(transport, /pedalId\?: number/)
  assert.match(mapper, /provider: item\.provider/)
  assert.match(mapper, /providerDone: item\.providerDone/)
  assert.match(mapper, /fromPrevious: item\.fromPrevious/)
  assert.match(mapper, /session: item\.session/)
  assert.match(mapper, /hasTabMatch: item\.hasTabMatch/)
  assert.match(mapper, /pedalId: item\.pedalId/)
  assert.match(mapper, /affordance:/)
  assert.match(submission, /options\.response\.selectedSuggestion\?\.tabSwitchConfirmed === true/)
  assert.match(submission, /options\.api\.openSelection\(selectionPayload\)/)
  assert.match(controller, /this\.dependencies\.submission\.submit\(\{/)
})

test('address bar routes Radius Chrome-WebUI aliases through renderer navigation', () => {
  const controller = readOmniboxSessionControllerSource()
  const submission = readSource(
    'src/renderer/features/navigation/services/renderer-omnibox-submission-service.ts',
  )

  assert.match(
    submission,
    /const aliasTarget = selectedSuggestion\?\.url[\s\S]*?resolveInternalPageAlias\(selectedSuggestion\.url\)/,
    'selected native suggestions should compute the real load target for user-facing Radius aliases',
  )
  assert.match(
    submission,
    /aliasTarget !== selectedSuggestion\.url/,
    'renderer navigation should be required when the display URL differs from the load target',
  )
  assert.match(
    submission,
    /options\.api\?\.openSelection && !needsRendererNavigation/,
    'native openSelection should not open radius:// aliases that must load as chrome:// URLs',
  )
  assert.match(
    submission,
    /needsRendererNavigation[\s\S]*\? aliasTarget[\s\S]*: selectedSuggestion\.url/,
    'fallback submit should pass the resolved load target when native opening is bypassed',
  )
  assert.match(controller, /this\.dependencies\.submission\.submit\(\{/)
})

test('address bar filters entity suggestions before showing native rows', () => {
  const controller = readOmniboxSessionControllerSource()
  const mapper = readSource(
    'src/renderer/features/navigation/services/renderer-omnibox-result-mapper.ts',
  )

  assert.match(mapper, /function isEntitySuggestion/)
  assert.match(controller, /const NATIVE_OMNIBOX_RESULT_BATCH_SIZE = 12/)
  assert.match(mapper, /function selectVisibleNativeSuggestions/)
  assert.match(mapper, /const preferTail =/)
  assert.match(mapper, /\.filter\(\(item\) => !isEntitySuggestion\(item\)\)/)
  assert.match(mapper, /\.slice\(0, MAX_NATIVE_OMNIBOX_SUGGESTION_ROWS\)/)
  assert.match(controller, /maxResults: NATIVE_OMNIBOX_RESULT_BATCH_SIZE/)
})

test('address bar renders generic search rows with the active Radius search provider', () => {
  const mapper = readSource(
    'src/renderer/features/navigation/services/renderer-omnibox-result-mapper.ts',
  )

  assert.match(mapper, /function isGenericSearchSuggestion/)
  assert.match(mapper, /function formatTailSuggestionTitle/)
  assert.match(mapper, /item\.type === 'search-suggest-tail'/)
  assert.match(mapper, /const tails =/)
  assert.match(mapper, /`\.\.\. \$\{contents\}`/)
  assert.match(mapper, /function isHttpWebsiteUrl/)
  assert.match(mapper, /getBuiltInSearchProviderForSearchUrl/)
  assert.match(mapper, /extractSearchTermsFromUrl/)
  assert.match(
    mapper,
    /const destinationUrl = preserveNativeAuthority[\s\S]*?\? item\.destinationUrl[\s\S]*?: isGenericSearch[\s\S]*?\? normalizeAddressBarInput/,
  )
  assert.match(mapper, /normalizeAddressBarInput\(searchText, isValidAddressBarUrl/)
  assert.match(mapper, /const searchHasWebsiteFavicon =/)
  assert.match(mapper, /isValidAddressBarUrl\(searchText\)/)
  assert.match(mapper, /destinationIsHttpWebsite \?\?= isHttpWebsiteUrl\(destinationUrl\)/)
  assert.match(mapper, /!isGenericSearch && isHttpWebsiteDestination\(\)/)
  assert.match(mapper, /\$\{options\.searchProvider\.name\} Search/)
  assert.match(mapper, /requestId: preserveNativeAuthority \|\| !isGenericSearch \? options\.result\.requestId : undefined/)
})

test('address bar resolves page suggestion favicons from native saved favicon storage', () => {
  const transport = readSource(
    'src/renderer/features/navigation/services/renderer-omnibox-chromium-session-service.ts',
  )
  const mapper = readSource(
    'src/renderer/features/navigation/services/renderer-omnibox-result-mapper.ts',
  )

  assert.match(mapper, /ensureSavedPageFaviconDataUri/)
  assert.match(transport, /getFaviconForPageUrl\?:/)
  assert.match(mapper, /this\.host\.getCachedFavicon\(destinationUrl\)/)
  assert.match(mapper, /this\.host\.ensureSavedPageFavicon/)
  assert.doesNotMatch(mapper, /\/favicon\.ico/)
})

test('address bar renders search-engine history urls as search suggestions', () => {
  const mapper = readSource(
    'src/renderer/features/navigation/services/renderer-omnibox-result-mapper.ts',
  )

  assert.match(mapper, /function dedupeSearchSuggestions/)
  assert.match(mapper, /const searchHistoryProvider = getBuiltInSearchProviderForSearchUrl\(destinationUrl\)/)
  assert.match(mapper, /const searchHistoryText = searchHistoryProvider \? extractSearchTermsFromUrl\(destinationUrl\) : null/)
  assert.match(mapper, /const isSearchEngineHistorySuggestion = Boolean/)
  assert.match(mapper, /isSearchEngineHistorySuggestion[\s\S]*?\? searchHistoryText \|\| destinationUrl/)
  assert.match(mapper, /searchHistoryProvider\?\.name \?\? options\.searchProvider\.name/)
  assert.match(mapper, /type: isSearchEngineHistorySuggestion \? 'search-history' : item\.type/)
  assert.match(mapper, /dedupeSearchSuggestions\(suggestions\)/)
})

test('address bar shortens page suggestion subtitles to the site label', () => {
  const mapper = readSource(
    'src/renderer/features/navigation/services/renderer-omnibox-result-mapper.ts',
  )

  assert.match(mapper, /function formatSuggestionUrlSnippet/)
  assert.match(mapper, /parsed\.hostname\.replace\(\//)
  assert.match(mapper, /isPageLike[\s\S]*?\? formatSuggestionUrlSnippet\(destinationUrl\)/)
  assert.match(mapper, /url: destinationUrl/)
})

test('address bar supports native keyword activation and deletion events', () => {
  const controller = readOmniboxSessionControllerSource()
  const queryState = readSource(
    'src/renderer/features/navigation/services/renderer-omnibox-query-state-service.ts',
  )
  const transport = readSource(
    'src/renderer/features/navigation/services/renderer-omnibox-chromium-session-service.ts',
  )
  const actionService = readSource(
    'src/renderer/features/navigation/services/renderer-omnibox-action-service.ts',
  )
  const presentation = readSource(
    'src/renderer/features/navigation/services/renderer-omnibox-presentation-service.ts',
  )

  assert.match(queryState, /keywordSpaceTriggeringEnabledValue/)
  assert.match(queryState, /keywordModeValue/)
  assert.match(queryState, /keywordModeForValue/)
  assert.match(presentation, /KEYWORD_SCOPE_PLACEHOLDER = 'Enter a word or two'/)
  assert.match(queryState, /applyKeywordScopePrimer/)
  assert.match(queryState, /keyword-scope-placeholder/)
  assert.match(presentation, /omniboxOverlayScopeForKeywordMode/)
  assert.match(queryState, /params\.preventInlineAutocomplete === true \|\| Boolean\(keywordModeEntryMethod\)/)
  assert.match(queryState, /event\.keywordHintActivated/)
  assert.match(queryState, /keywordModeEntryMethod/)
  assert.match(controller, /nativeLineIndex/)
  assert.match(controller, /event\.type === 'delete-suggestion'/)
  assert.match(transport, /deleteSuggestion\?: \(deletion:/)
  assert.match(controller, /this\.dependencies\.actions\.deleteSuggestion\(\{/)
  assert.match(actionService, /matchId: selected\.id/)
  assert.match(actionService, /const suggestions = remaining\.length > 0[\s\S]*?\? remaining[\s\S]*?: options\.hasStreamingSession[\s\S]*?\? \[\][\s\S]*?: buildTypedSearchFallback/)
  assert.match(actionService, /index: selected\.nativeLineIndex \?\? selected\.index/)
})

test('omnibox services handle tabs and page keyword scopes outside the address bar', () => {
  const controller = readOmniboxSessionControllerSource()
  const windowController = readOmniboxWindowControllerSource()
  const contracts = readOmnibarContractsSource()
  const queryState = readSource(
    'src/renderer/features/navigation/services/renderer-omnibox-query-state-service.ts',
  )
  const localScopeService = readSource(
    'src/renderer/features/navigation/services/renderer-omnibox-local-scope-service.ts',
  )
  const submission = readSource(
    'src/renderer/features/navigation/services/renderer-omnibox-submission-service.ts',
  )

  assert.match(queryState, /this\.localScope\.buildSuggestions/)
  assert.match(queryState, /this\.localScope\.keywordModeForInput/)
  assert.match(controller, /this\.dependencies\.submission\.submit\(\{/)
  assert.match(submission, /this\.localScope\.resolveSubmission\(\{/)
  assert.match(localScopeService, /buildLocalOmnibarScopeSuggestions/)
  assert.match(localScopeService, /parseLocalOmnibarScopeInput/)
  assert.match(localScopeService, /function localKeywordModeLabel/)
  assert.match(controller, /this\.buildLocalSuggestions\(active, transition\.input\)/)
  assert.match(submission, /options\.ports\.openPageSearch\(localSubmission\.pageSearchQuery\)/)
  assert.match(submission, /const openTabTargetId = localSubmission\.openTabId/)
  assert.match(localScopeService, /selectedSuggestion\?\.type === 'page-search'/)
  assert.match(localScopeService, /const localTabFallback = scope\?\.kind === 'tabs'/)
  assert.match(localScopeService, /findOpenTabSuggestionTarget/)
  assert.match(localScopeService, /openTabId: params\.tabSwitchConfirmed/)
  assert.match(windowController, /new CustomEvent\(FIND_COMMAND_EVENT/)
  assert.doesNotMatch(readAddressBarSource(), /new CustomEvent\(FIND_COMMAND_EVENT/)
  assert.match(contracts, /tabId\?: number/)
})

test('local omnibar scope helpers build native tabs and page suggestions without chromium providers', () => {
  const source = readSource('src/renderer/features/navigation/lib/omnibar-suggestions.ts')
  const service = readSource(
    'src/renderer/features/navigation/services/renderer-omnibox-local-scope-service.ts',
  )

  assert.match(source, /export type LocalOmnibarScopeKind = 'tabs' \| 'page'/)
  assert.match(source, /parseLocalOmnibarScopeInput/)
  assert.match(source, /buildLocalOmnibarScopeSuggestions/)
  assert.match(source, /type: 'page-search'/)
  assert.match(source, /type: 'tab-switch'/)
  assert.match(source, /hasTabMatch: true/)
  assert.match(source, /actionHints: \['Switch to this tab'\]/)
  assert.match(source, /allowedToBeDefaultMatch: false/)
  assert.match(source, /getCachedFaviconDataUri\(rawFavicon\)/)
  assert.doesNotMatch(source, /ensureFaviconDataUri/)
  assert.match(source, /tab-observation/)
  assert.doesNotMatch(source, /tabs\/hooks\/use-contentview-runtime/)
  assert.match(service, /class OmniboxLocalScopeService/)
  assert.match(service, /resolveSubmission\(params:/)
})

test('find-in-page command events can open native page search with an initial query', () => {
  const source = readFindInPageServiceSource()
  const eventSource = readSource('src/renderer/features/shell/lib/find-in-page-result.ts')
  const nativeSource = readNativeFindInPageSource()

  assert.match(eventSource, /export type FindCommandEventDetail/)
  assert.match(eventSource, /query\?: string/)
  assert.match(eventSource, /activeOrdinal\?: number/)
  assert.match(eventSource, /firstNonNegativeFiniteNumber/)
  assert.match(eventSource, /getFoundInPageFinalUpdate/)
  assert.match(source, /CustomEvent<FindCommandEventDetail>/)
  assert.match(source, /const requestedQuery = query\?\.trim\(\) \?\? ''/)
  assert.match(source, /this\.searchText = requestedQuery/)
  assert.match(source, /this\.runFindInPage\(this\.searchText, \{ forward: true, findNext: false \}\)/)
  assert.match(source, /PENDING_FIND_SESSION_ID/)
  assert.match(source, /currentFindSessionId/)
  assert.match(source, /webContents\.find\.next\?\.\(query, \{ forward \}\)/)
  assert.match(source, /result\.activeOrdinal/)
  assert.match(source, /this\.stopFindInPage\('keepSelection'\)/)
  assert.match(nativeSource, /matchCount:-1 active:-1/)
  assert.match(nativeSource, /hasKnownResult/)
})

test('omnibar shared and bridge contracts preserve native selected-suggestion event data', () => {
  const contracts = readOmnibarContractsSource()
  const bridge = readNativeBridgeSource()
  const payloadParser = readSource(
    'src/main/features/navigation/omnibar-native-payload.ts',
  )
  const nativeOverlay = readNativeOverlaySource()

  assert.match(contracts, /OmnibarSuggestionSessionState/)
  assert.match(contracts, /provider\?: string/)
  assert.match(contracts, /contentsPrefix\?: string/)
  assert.match(contracts, /OmnibarOverlayScope/)
  assert.match(contracts, /scope\?: OmnibarOverlayScope \| null/)
  assert.match(contracts, /OmnibarOverlaySelection/)
  assert.match(contracts, /selection\?: OmnibarOverlaySelection \| null/)
  assert.match(contracts, /defaultIndex\?: number \| null/)
  assert.match(contracts, /nativeLineIndex\?: number/)
  assert.match(contracts, /tabSwitchConfirmed\?: boolean/)
  assert.match(contracts, /keywordHintActivated\?: boolean/)
  assert.match(contracts, /preventInlineAutocomplete\?: boolean/)
  assert.match(bridge, /parseNativeOmnibarInputEvent/)
  assert.match(payloadParser, /nativeLineIndex !== undefined \? \{ nativeLineIndex \} : \{\}/)
  assert.match(payloadParser, /candidate\.tabSwitchConfirmed === true/)
  assert.match(payloadParser, /keywordHintActivated: parsed\.keywordHintActivated === true/)
  assert.match(payloadParser, /preventInlineAutocomplete: parsed\.preventInlineAutocomplete === true/)
  assert.match(nativeOverlay, /SelectedSuggestionPayload/)
  assert.match(nativeOverlay, /updateScopeFromPayload/)
  assert.match(nativeOverlay, /scopeLabelFromSuggestion/)
  assert.match(nativeOverlay, /applyInlineAutocompletionIfAvailable/)
  assert.match(nativeOverlay, /inlineAutocompletionRange/)
  assert.match(nativeOverlay, /NSMakeRange\(typedDisplay\.length,\s*display\.length - typedDisplay\.length\)/)
  assert.match(nativeOverlay, /editorDisplayValueExcludingInlineAutocompletion/)
  assert.match(nativeOverlay, /restoreInlineAutocompletionFromPreviousDisplay/)
  assert.match(nativeOverlay, /applyInlineAutocompletionDisplay/)
  assert.match(nativeOverlay, /preserveInlineAutocompletionThroughPrimerSuggestionsForTypedDisplay/)
  assert.match(nativeOverlay, /suggestionsAreInlineAutocompletionPrimersOnly/)
  assert.match(nativeOverlay, /defaultSelectedSuggestionIndexForSuggestions/)
  assert.match(nativeOverlay, /SuggestionStableIdentity/)
  assert.match(nativeOverlay, /updateSuggestions:\(NSArray\*\)suggestions\s+selection:\(NSDictionary\*\)selection\s+defaultIndex:\(NSNumber\*\)defaultIndex/)
  assert.match(nativeOverlay, /self\.hasNativeSelectionMetadata = hasNativeSelection \|\| hasNativeDefault/)
  assert.match(nativeOverlay, /SuggestionIndexForMatchId\(normalized, matchId\)/)
  assert.match(nativeOverlay, /BoundedSuggestionIndex\(\[defaultIndex integerValue\], normalized\)/)
  assert.match(nativeOverlay, /selectedRangeMatchesInlineAutocompletion/)
  assert.match(nativeOverlay, /selectionHighlightVisible/)
  assert.match(nativeOverlay, /confirmSelectedTabSwitchIfAvailable/)
  assert.match(nativeOverlay, /IsOpenTabSuggestion/)
  assert.match(nativeOverlay, /tabSwitchConfirmed/)
  assert.match(nativeOverlay, /tabSwitchActionConfirmed/)
  assert.match(nativeOverlay, /deleteToBeginningOfLineFromInlineAutocompletionIfNeeded/)
  assert.match(nativeOverlay, /deleteWordBackwardFromInlineAutocompletionIfNeeded/)
  assert.match(nativeOverlay, /wordBackwardDeletionLocationForDisplayValue:/)
  assert.match(nativeOverlay, /selectInitialTextOnShow/)
  assert.match(nativeOverlay, /scrollRangeToVisible:NSMakeRange\(location, 0\)/)
  assert.match(nativeOverlay, /typedPrefix:/)
  assert.match(nativeOverlay, /titleMatchFont/)
  assert.match(nativeOverlay, /KeywordShortcutSymbolName/)
  assert.match(nativeOverlay, /@"@bookmark"/)
  assert.match(nativeOverlay, /@"clock\.arrow\.circlepath"/)
  assert.match(nativeOverlay, /@"rectangle\.stack"/)
  assert.match(nativeOverlay, /@"doc\.text\.magnifyingglass"/)
  assert.match(nativeOverlay, /refreshVisibleSuggestionRows/)
  assert.match(nativeOverlay, /scheduleResizeForSuggestionCount/)
  assert.match(nativeOverlay, /scheduledTimerWithTimeInterval:0\.14/)
  assert.match(nativeOverlay, /SerializeDeleteSuggestionEvent/)
  assert.match(nativeOverlay, /dict\[@"keywordHintActivated"\] = @YES/)
  assert.match(nativeOverlay, /dict\[@"preventInlineAutocomplete"\] = @YES/)
})

test('focused-session host hides the native omnibar when its active target changes', () => {
  const source = readOmniboxWindowControllerSource()
  const focusedSession = readSource(
    'src/renderer/features/navigation/services/renderer-omnibox-focused-session-service.ts',
  )
  const lifecycle = readSource(
    'src/renderer/features/navigation/services/renderer-omnibox-session-lifecycle.ts',
  )

  assert.match(source, /entry\.focusedSession\.update\(\{/)
  assert.match(focusedSession, /!this\.lifecycle\.matchesTarget\(enabledTargetTabId, binding\.webContentsId\)/)
  assert.match(focusedSession, /'active-tab-change'/)
  assert.match(lifecycle, /hideOmnibarOverlay\(\{ promptId \}\)/)
})
