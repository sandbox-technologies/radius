// Wiring guard for the inline-autocomplete fix. The behavioral tests cover
// the gate and native decision; these assertions ensure every production hop
// remains connected from Electron through the renderer, main, and AppKit.

import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'

const repoRoot = resolve(import.meta.dirname, '../..')

function read(relativePath: string): string {
  return readFileSync(resolve(repoRoot, relativePath), 'utf8')
}

test('IPC contract carries native result identity into browser-process presentation', () => {
  const contract = read('src/shared/omnibar-overlay/contracts.ts')
  assert.match(
    contract,
    /interface OmnibarOverlayUpdateRequest[\s\S]*?defaultMatchChanged\?: boolean/,
  )
  assert.match(contract, /resultSeq\?: number/)
  assert.match(contract, /sessionId\?: string/)
  assert.match(contract, /done\?: boolean/)
})

test('main process forwards defaultMatchChanged to the native bridge', () => {
  const main = read('src/main/features/navigation/omnibar-overlay.ts')
  assert.match(main, /const defaultMatchChanged = request\?\.defaultMatchChanged !== false/)
  assert.match(main, /bridge\.updateOmnibarOverlay\([\s\S]*?defaultMatchChanged,/)
  assert.match(main, /createOmnibarPresentationController/)
  assert.match(main, /presentationController\.submit\(/)
  assert.match(
    main,
    /finally \{\s*presentationController\.cancel\(request\.promptId\)[\s\S]*leaveNativeBrowserSurface/,
  )
})

test('shared coordinator uses the out-of-order batch gate and forwards the native signal', () => {
  const controller = read('src/shared/navigation/omnibox/session-controller.ts')
  const query = read('src/shared/navigation/omnibox/query-state-service.ts')
  assert.match(query, /private batchGate = createOmniboxBatchGate\(\)/)
  assert.match(controller, /this\.dependencies\.queryState\.noteBatchReceived\(input, resultSeq\)/)
  assert.match(
    controller,
    /if \(!this\.dependencies\.queryState\.shouldApplyBatch\(input, resultSeq\)\) \{/,
  )
  assert.match(query, /this\.batchGate\.reset\(\)/)
  assert.match(controller, /defaultMatchChanged: result\.defaultMatchChanged !== false/)
  assert.match(controller, /resultSeq: resultSeq \?\? undefined/)
  assert.match(controller, /sessionId,/)
  assert.match(controller, /done: result\.done === true/)
})

test('native overlay consumes the signal and applies inline stickiness', () => {
  const native = read('native/macos-omnibar-overlay/src/omnibar_overlay_bridge.mm')

  assert.match(native, /BSShouldPreserveInlineAutocompletion\(/)
  assert.match(native, /defaultMatchChanged:\(BOOL\)defaultMatchChanged/)
  assert.match(native, /payload\[@"defaultMatchChanged"\]/)
  assert.match(native, /self\.scopeStateInitialized &&[\s\S]*BSOmnibarScopeStateMatches\([\s\S]*return;/)
  assert.match(native, /return \[editor\.string copy\] \?: @"";/)
  assert.match(native, /_lastRenderedSuggestion/)
  assert.match(native, /isEqualToDictionary:suggestion/)
})

test('Radius uses Chrome desktop row count and NTP page context', () => {
  const controller = read('src/shared/navigation/omnibox/session-controller.ts')
  const mapper = read('src/shared/navigation/omnibox/result-mapper.ts')
  const main = read('src/main/features/navigation/omnibar-overlay.ts')
  const native = read('native/macos-omnibar-overlay/src/omnibar_overlay_bridge.mm')

  assert.match(mapper, /MAX_NATIVE_OMNIBOX_SUGGESTION_ROWS = 8/)
  assert.match(main, /MAX_OMNIBAR_SUGGESTION_ROWS = 8/)
  assert.match(native, /kOmnibarMaxVisibleSuggestions = 8/)
  assert.match(controller, /function omniboxCurrentPageUrl\([\s\S]*isNewtabUrl\(rawUrl\)[\s\S]*isChatPageUrl\(rawUrl\)/)
  assert.match(controller, /startZeroSuggestPrefetch\?\.\(\{\s*currentUrl: omniboxCurrentPageUrl\(rawUrl\)/)
  assert.match(controller, /currentUrl: omniboxCurrentPageUrl\(active\.currentUrl\)/)
})

test('Electron forwards result identity and mirrors live sessions to the profile-scoped debug emitter', (t) => {
  const forkRoot = resolve(process.env.INSPECTOR_ELECTRON_SRC_ROOT ?? resolve(repoRoot, '../electron-dev/src'), 'electron')
  if (!existsSync(forkRoot)) {
    t.skip('Electron fork checkout is unavailable')
    return
  }

  const mojom = readFileSync(
    resolve(forkRoot, 'shell/common/api/electron_api_contents_view.mojom'),
    'utf8',
  )
  const implementation = readFileSync(
    resolve(forkRoot, 'shell/browser/api/per_web_contents/omnibox_impl.cc'),
    'utf8',
  )
  const marshaling = readFileSync(
    resolve(forkRoot, 'shell/renderer/api/electron_api_web_contents_native.cc'),
    'utf8',
  )
  const converter = readFileSync(resolve(forkRoot, 'shell/common/gin_converters/omnibox_converter.h'), 'utf8')

  assert.match(
    mojom,
    /struct OmniboxSuggestResult \{[\s\S]*?bool default_match_changed;[\s\S]*?uint32 result_seq;/,
  )
  assert.match(implementation, /EmitResult\(controller, default_match_changed\)/)
  assert.match(implementation, /result->result_seq = result_seq_\+\+;/)
  assert.match(marshaling, /shell\/common\/gin_converters\/omnibox_converter\.h/)
  assert.match(marshaling, /return omnibox_data::OmniboxResultToValue\(result\)/)
  assert.match(converter, /out\.Set\("defaultMatchChanged", result->default_match_changed\);/)
  assert.match(converter, /out\.Set\("resultSeq", static_cast<int>\(result->result_seq\)\);/)
  assert.match(implementation, /autocomplete_controller_emitter\.h/)
  assert.match(
    implementation,
    /GetAutocompleteControllerEmitter\([\s\S]*?controller_->AddObserver\(emitter\);/,
  )
  assert.match(implementation, /CreateDebugAutocompleteController\(/)
})
