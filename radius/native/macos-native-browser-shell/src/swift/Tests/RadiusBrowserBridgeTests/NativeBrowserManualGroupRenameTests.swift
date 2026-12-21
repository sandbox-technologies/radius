import AppKit
import CElectronNativeBrowser
import XCTest
@testable import ElectronBrowser
@testable import RadiusBrowserWindow
@testable import RadiusNativeTabs

final class NativeBrowserManualGroupRenameTests: XCTestCase {
  private enum Rejection: Error { case product }
  @MainActor func testSubmittingUnchangedNativeNameUsesProductRenameBeforeOneNativeWrite() async throws {
    let fake = FakeBrowser()
    fake.state.tab_count = 2
    fake.mutateCatalog = { [unowned fake] in $0.view.pointee.state = fake.state }
    var api = FakeBrowser.addingLayout(FakeBrowser.navigationCommandAPI)
    let viewport = FakeBrowser.viewportAPI
    api.capabilities |= UInt64(ELECTRON_NATIVE_BROWSER_CAP_GROUP_PROPERTIES | ELECTRON_NATIVE_BROWSER_CAP_VIEWPORTS)
    api.acquire_viewports = viewport.acquire_viewports
    api.read_viewport_state = viewport.read_viewport_state
    api.read_viewport = viewport.read_viewport
    api.present_viewports = viewport.present_viewports
    api.focus_viewport = viewport.focus_viewport
    api.update_group = FakeBrowser.groupPropertiesAPI.update_group
    let session = try NativeBrowserWindowSession(client: NativeBrowserClient(nativeContentView: fake.nativeView, api: api),
      confirmClose: { _ in false }, resolveNavigation: { _ in .cancel },
      onDecisionCompletion: { _ in }, onDecisionFailure: { _, _ in })
    try session.start()
    let deadline = ContinuousClock.now.advanced(by: .seconds(3))
    while session.observation == nil && ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(1)) }
    let shown = try XCTUnwrap(session.observation)
    let group = try XCTUnwrap(shown.catalog.groups.first)
    let envelope = RadiusNativeShellIntentEnvelope(sourceRevision: 1,
      sourceNativeRevision: Int(shown.snapshot.modelRevision),
      sourceNativeLayoutRevision: Int(shown.snapshot.layoutRevision), shellId: "manual-test")
    var manualIntents = 0
    var reject = false
    let source = NSView(frame: .zero)
    let binding = RadiusNativeBrowserBinding(sourceView: source, session: session,
      product: .init(shell: .init(shellId: "manual-test"), groupIDs: [group.id: "g"]), preferences: .standard,
      newTabOptions: { _, _ in throw RadiusNativeBrowserBindingError.notAttached },
      productIntent: { intent, received, observation in
        guard case .groupCommand(let id, .renameGroup, let value) = intent else { return XCTFail("Wrong product command") }
        XCTAssertEqual(id, "g"); XCTAssertEqual(value, group.title)
        XCTAssertEqual(received.commandId, envelope.commandId)
        XCTAssertEqual(received.sourceRevision, envelope.sourceRevision)
        XCTAssertEqual(received.sourceNativeRevision, envelope.sourceNativeRevision)
        XCTAssertEqual(received.sourceNativeLayoutRevision, envelope.sourceNativeLayoutRevision)
        XCTAssertEqual(observation, shown)
        if reject { throw Rejection.product }
        // The paired TS integration test exercises the real product dispatcher,
        // command service and model opt-out, including three later additions.
        manualIntents += 1
        _ = try session.updateGroup(group.nativeGroupID!, properties: .init(title: value), from: observation)
      }, hoverServices: .init(prepare: { _ in throw RadiusNativeBrowserBindingError.notAttached }, perform: { _, _ in }), onError: { _ in })
    let receipt = try await binding.dispatch(.groupCommand(groupId: "g", command: .renameGroup, value: group.title),
      envelope: envelope, shown: shown)
    XCTAssertNil(receipt, "Product acknowledgements must not invent a native accepted revision")
    XCTAssertEqual(manualIntents, 1)
    XCTAssertEqual(fake.groupProperties.calls.count, 1, "Do not replay the rename after product ownership")
    let sent = try XCTUnwrap(fake.groupProperties.calls.first)
    XCTAssertEqual(sent.model, shown.snapshot.modelRevision)
    XCTAssertEqual(sent.layout, shown.snapshot.layoutRevision)
    reject = true
    do {
      _ = try await binding.dispatch(.groupCommand(groupId: "g", command: .renameGroup, value: group.title),
        envelope: envelope, shown: shown)
      XCTFail("Product rejection must reach receive()'s failed acknowledgement")
    } catch Rejection.product {}
    XCTAssertEqual(fake.groupProperties.calls.count, 1)
    try await session.shutdown()
  }
}
