import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'

const source = (path: string) => readFileSync(resolve(import.meta.dirname, '../..', path), 'utf8')
const engineRoot = process.env.INSPECTOR_ELECTRON_SRC_ROOT
const engine = (path: string) => readFileSync(resolve(engineRoot!, 'electron', path), 'utf8')
function body(text: string, start: string, end: string): string {
  const from = text.indexOf(start)
  const to = text.indexOf(end, from)
  assert.ok(from >= 0 && to > from, `missing source boundary: ${start}`)
  return text.slice(from, to)
}

test('Radius sends one revision-fenced close without persistence demotion or restoration', () => {
  const manager = source('src/renderer/features/tabs/runtime/tab-manager.ts')
  assert.doesNotMatch(manager, /demotePersistentMetadataForClose|restorePersistentMetadataAfterBlockedClose/)
  const batch = body(manager, '  async requestCloseTabs(', '  private async requestCloseNativeActiveTabNow(')
  assert.match(batch, /expectedRevision: options.expectedRevision/)
  assert.match(batch, /expectedLayoutRevision: options.expectedLayoutRevision/)
  assert.doesNotMatch(batch, /setMetadata\(/)
  const active = body(manager, '  private async requestCloseNativeActiveTabNow(', '  private async requestCreateActiveTabNow(')
  assert.match(active, /expectedRevision: options.expectedRevision/)
  assert.doesNotMatch(active, /setMetadata\(/)
})

test('native close retires persistent identity only after beforeunload precheck and before detach', {
  skip: !engineRoot && 'set INSPECTOR_ELECTRON_SRC_ROOT to the exact engine source checkout',
}, () => {
  const holder = engine('shell/browser/api/electron_api_web_contents_holder.cc')
  const fast = body(holder, 'bool WebContentsHolder::CloseFastIfNoBeforeUnload(', 'void WebContentsHolder::Close(')
  const beforeUnloadGuard = fast.indexOf('"beforeunload-required"')
  assert.ok(beforeUnloadGuard >= 0 && beforeUnloadGuard < fast.indexOf('StashForLiveRestoreClose('))
  for (const [start, end] of [
    ['void WebContentsHolder::DestroyImpl(', 'void WebContentsHolder::FinishDeferredGuestTeardown('],
    ['bool WebContentsHolder::StashForLiveRestoreClose(', 'void WebContentsHolder::ResolveCloseRequest('],
  ]) {
    const closing = body(holder, start, end)
    const retirement = closing.indexOf('ElectronPersistentTabService::NotifyTabWillClose(')
    assert.ok(retirement >= 0 && retirement < closing.indexOf('DetachTabAtForInsertion('))
  }
  const service = engine('shell/browser/tabs/electron_persistent_tab_service.cc')
  const retire = body(service, 'void ElectronPersistentTabService::MarkTabWillClose(', 'void ElectronPersistentTabService::ClearTabWillClose(')
  assert.match(retire, /closing_web_contents_ids_\.insert/)
  assert.match(retire, /MetadataJsonWithMarker\(holder->metadata_json\(\), std::nullopt\)/)
  assert.match(retire, /RemovePersistentEntry\(marker->id/)
})

test('native batch close retains the expected model and layout revision rejection guards', {
  skip: !engineRoot && 'set INSPECTOR_ELECTRON_SRC_ROOT to the exact engine source checkout',
}, () => {
  const service = engine('shell/browser/api/electron_api_web_contents_service.cc')
  const from = service.indexOf('void WebContentsServiceImpl::CloseTabsFastIfNoBeforeUnload(')
  const close = service.indexOf('WebContentsHolder::CloseFastIfNoBeforeUnload(', from)
  assert.ok(from >= 0 && close > from)
  const validation = service.slice(from, close)
  assert.match(validation, /CurrentWindowRevisionForEmbedder\(embedder\) != expected_revision/)
  assert.match(validation, /expected_layout_revision_is_stale/)
  assert.match(validation, /Tab strip close expected revision is stale/)
})
