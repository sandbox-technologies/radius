import CElectronNativeBrowser
import CoreGraphics
import XCTest
@testable import ElectronBrowser

final class FakePaneDrag {
  var bufferAddresses: [UInt] = []
  var phases: [UInt32] = []
  var frames: [ElectronNativeBrowserPaneFrameV1] = []
  var move: ElectronNativeBrowserMovePaneV1?
  var moveCalls = 0
  var moveStatus: UInt32 = 0
  var finishStatus: UInt32 = 0
  var prepareStatus: UInt32 = 0
}
extension FakeBrowser {
  static var paneAPI: ElectronNativeBrowserAPIv1 {
    var table = viewportAPI
    table.capabilities |= UInt64(ELECTRON_NATIVE_BROWSER_CAP_PANE_DRAG_CHROME)
    table.present_pane_drag = { host, input in
      let control = FakeBrowser.from(host).paneDrag, input = input!.pointee
      control.phases.append(input.phase)
      if let pointer = input.frames { control.bufferAddresses.append(UInt(bitPattern: pointer)) }
      control.frames = Array(UnsafeBufferPointer(start: input.frames, count: Int(input.count)))
      return input.phase == 4 ? control.prepareStatus : (input.phase == 3 || input.phase == 5) ? control.finishStatus : 0
    }
    table.move_pane = { host, input, output in
      let fake = FakeBrowser.from(host)
      fake.paneDrag.moveCalls += 1
      fake.paneDrag.move = input!.pointee
      let status = fake.paneDrag.moveStatus
      if status == 0 { fake.state.layout_revision += 1 }
      output?.pointee = .init(status: status, changed: status == 0 ? 1 : 0, replayed: 0, reserved: 0, state: fake.state)
      return status
    }
    return table
  }
}
@MainActor final class NativeBrowserPaneDragTests: XCTestCase {
  func testDestinationPreparationIsDeduplicatedAndNeverCommitsLayout() throws {
    let fake = FakeBrowser()
    var api = FakeBrowser.paneAPI
    api.capabilities |= UInt64(ELECTRON_NATIVE_BROWSER_CAP_PANE_PREVIEWS)
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: api)
    defer { try? client.close() }
    let before = try client.readSnapshot()
    let drag = try NativeBrowserPaneDrag(client: client, frames: frames, expecting: before)
    try drag.preparePreviews(frames)
    try drag.preparePreviews(frames)
    for _ in 0..<100 { try drag.update(frames) }
    XCTAssertEqual(fake.paneDrag.phases.filter { $0 == 6 }.count, 1)
    XCTAssertNil(fake.paneDrag.move)
    XCTAssertEqual(try client.readSnapshot(), before)
    try drag.suspendPreviews(frames)
    try drag.suspendPreviews(frames)
    XCTAssertEqual(fake.paneDrag.phases.filter { $0 == 7 }.count, 1)
    try drag.preparePreviews(frames)
    XCTAssertEqual(fake.paneDrag.phases.last, 6)
    _ = try drag.commit(source: frames[0].tabID, target: frames[1].tabID, zone: 0)
    XCTAssertThrowsError(try drag.preparePreviews(frames))
    drag.cancel()
  }

  func testPreparationRequiresCapabilityAndExactAcquiredPanes() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.paneAPI)
    defer { try? client.close() }
    let drag = try NativeBrowserPaneDrag(client: client, frames: frames, expecting: client.readSnapshot())
    XCTAssertThrowsError(try drag.preparePreviews(frames))
    XCTAssertEqual(fake.paneDrag.phases, [0])
    drag.cancel()
    var api = FakeBrowser.paneAPI
    api.capabilities |= UInt64(ELECTRON_NATIVE_BROWSER_CAP_PANE_PREVIEWS)
    let supported = try NativeBrowserClient(nativeContentView: fake.nativeView, api: api)
    defer { try? supported.close() }
    let other = try NativeBrowserPaneDrag(client: supported, frames: frames, expecting: supported.readSnapshot())
    XCTAssertThrowsError(try other.preparePreviews([frames[0]]))
    other.cancel()
  }
  func testReturnWaitsForPresentationWithoutInventingALayoutCommit() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.paneAPI)
    defer { try? client.close() }
    let before = try client.readSnapshot()
    let drag = try NativeBrowserPaneDrag(client: client, frames: frames, expecting: before)
    fake.paneDrag.finishStatus = UInt32(ELECTRON_NATIVE_BROWSER_BUSY)
    XCTAssertFalse(try drag.finishReturning(frames))
    XCTAssertTrue(drag.active)
    XCTAssertFalse(drag.committed)
    XCTAssertNil(fake.paneDrag.move)
    XCTAssertEqual(try client.readSnapshot(), before)
    fake.paneDrag.finishStatus = 0
    XCTAssertTrue(try drag.finishReturning(frames))
    XCTAssertFalse(drag.active)
    drag.cancel()
    XCTAssertEqual(fake.paneDrag.phases, [0, 3, 3], "Accepted visual return must not fall back to immediate cancellation")
  }

  func testInterruptedReturnCancelsLeaseExactlyOnce() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.paneAPI)
    defer { try? client.close() }
    let drag = try NativeBrowserPaneDrag(client: client, frames: frames, expecting: client.readSnapshot())
    fake.paneDrag.finishStatus = UInt32(ELECTRON_NATIVE_BROWSER_BUSY)
    XCTAssertFalse(try drag.finishReturning(frames))
    drag.cancel(); drag.cancel()
    XCTAssertThrowsError(try drag.finishReturning(frames))
    XCTAssertEqual(fake.paneDrag.phases, [0, 3, 2])
    XCTAssertNil(fake.paneDrag.move)
  }

  func testExternalSplitRetainsSingletonUntilExactFrameReceipt() throws {
    let fake = FakeBrowser(), other = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.paneAPI)
    let foreign = try NativeBrowserClient(nativeContentView: other.nativeView, api: FakeBrowser.paneAPI)
    defer { try? client.close(); try? foreign.close() }
    let before = try client.readSnapshot()
    let drag = try NativeBrowserPaneDrag(client: client, frames: [frames[0]], expecting: before)
    XCTAssertThrowsError(try drag.adoptCommittedLayout(before))
    XCTAssertThrowsError(try drag.adoptCommittedLayout(foreign.readSnapshot()))
    XCTAssertFalse(drag.committed)
    fake.state.model_revision += 1
    fake.state.layout_revision += 1
    fake.state.tab_count += 1
    let accepted = try client.readSnapshot()
    fake.state.model_revision += 1
    XCTAssertThrowsError(try drag.adoptCommittedLayout(accepted), "Stale receipts cannot end the preview")
    try drag.adoptCommittedLayout(client.readSnapshot())
    XCTAssertTrue(drag.committed)
    XCTAssertNil(fake.paneDrag.move, "The external command already owns the layout mutation")
    XCTAssertThrowsError(try drag.adoptCommittedLayout(client.readSnapshot()))
    fake.paneDrag.finishStatus = UInt32(ELECTRON_NATIVE_BROWSER_BUSY)
    XCTAssertFalse(try drag.finish([frames[0]]))
    XCTAssertTrue(drag.active)
    XCTAssertFalse(fake.paneDrag.phases.contains(2), "Mouse-up must not cancel the retained page")
    fake.paneDrag.finishStatus = 0
    XCTAssertTrue(try drag.finish([frames[0]]))
    drag.cancel()
    XCTAssertEqual(fake.paneDrag.phases, [0, 3, 3])
  }

  func testSidebarHandoffWaitsForVisibleSubsetWithoutWeakeningNormalUpdates() throws {
    let fake = FakeBrowser()
    var api = FakeBrowser.paneAPI
    api.capabilities |= UInt64(ELECTRON_NATIVE_BROWSER_CAP_PANE_SIDEBAR)
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: api)
    defer { try? client.close() }
    let drag = try NativeBrowserPaneDrag(client: client, frames: frames, expecting: client.readSnapshot())
    let remaining = [frames[0]]
    XCTAssertThrowsError(try drag.finishSidebar(remaining))
    _ = try drag.commit(source: 2, target: 1, zone: 5)
    XCTAssertThrowsError(try drag.update(remaining))
    XCTAssertThrowsError(try drag.finish(remaining))
    XCTAssertThrowsError(try drag.finishSidebar([]))
    XCTAssertThrowsError(try drag.finishSidebar([frames[0], frames[0]]))
    XCTAssertThrowsError(try drag.finishSidebar([.init(tabID: 99, frame: frames[0].frame)]))
    fake.paneDrag.finishStatus = UInt32(ELECTRON_NATIVE_BROWSER_BUSY)
    XCTAssertFalse(try drag.finishSidebar(remaining))
    XCTAssertTrue(drag.active)
    XCTAssertEqual(fake.paneDrag.phases.last, 5)
    fake.paneDrag.finishStatus = 0
    XCTAssertTrue(try drag.finishSidebar(remaining))
    XCTAssertFalse(drag.active)
  }

  func testSidebarExtractionRequiresCapabilityAndSendsOneNativeCommand() throws {
    for supported in [false, true] {
      let fake = FakeBrowser()
      var api = FakeBrowser.paneAPI
      if supported { api.capabilities |= UInt64(ELECTRON_NATIVE_BROWSER_CAP_PANE_SIDEBAR) }
      let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: api)
      defer { try? client.close() }
      let drag = try NativeBrowserPaneDrag(client: client, frames: frames, expecting: client.readSnapshot())
      XCTAssertEqual(drag.supportsSidebarDrop, supported)
      if supported {
        let result = try drag.commit(source: 1, target: 2, zone: 6)
        XCTAssertTrue(result.succeeded)
        XCTAssertEqual(fake.paneDrag.move?.source_id, 1)
        XCTAssertEqual(fake.paneDrag.move?.target_id, 2)
        XCTAssertEqual(fake.paneDrag.move?.zone, 6)
        XCTAssertThrowsError(try drag.commit(source: 1, target: 2, zone: 6))
      } else {
        XCTAssertThrowsError(try drag.commit(source: 1, target: 2, zone: 6))
        XCTAssertNil(fake.paneDrag.move)
      }
      drag.cancel()
    }
  }

  func testReusedFrameBufferPreservesValidationAndAllowsReorderedLeaseMembers() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.paneAPI)
    defer { try? client.close() }
    let drag = try NativeBrowserPaneDrag(client: client, frames: frames, expecting: client.readSnapshot())
    for step in 0..<100 {
      let next = frames.map { NativeBrowserPaneFrame(tabID: $0.tabID,
        frame: $0.frame.offsetBy(dx: CGFloat(step), dy: 0)) }
      try drag.update(next)
      XCTAssertEqual(fake.paneDrag.frames.map(\.x), next.map { Double($0.frame.minX) })
    }
    try drag.update(Array(frames.reversed()))
    XCTAssertEqual(Set(fake.paneDrag.bufferAddresses).count, 1, "One native buffer per lease, reused across updates")
    XCTAssertEqual(fake.paneDrag.frames.map(\.web_contents_id), frames.reversed().map(\.tabID))
    let count = fake.paneDrag.phases.count
    XCTAssertThrowsError(try drag.update([frames[0], frames[0], frames[2]]))
    XCTAssertThrowsError(try drag.update([.init(tabID: 99, frame: frames[0].frame), frames[1], frames[2]]))
    XCTAssertEqual(fake.paneDrag.phases.count, count)
    try drag.update(frames)
    drag.cancel()
  }
  func testLegacyFrameLayoutIsRejectedBeforeCallingNative() {
    var api = FakeBrowser.paneAPI
    XCTAssertTrue(NativeBrowserClient.hasPaneAPI(api))
    api.capabilities &= ~UInt64(ELECTRON_NATIVE_BROWSER_CAP_PANE_DRAG_CHROME)
    api.capabilities |= UInt64(ELECTRON_NATIVE_BROWSER_CAP_PANE_DRAG)
    XCTAssertFalse(NativeBrowserClient.hasPaneAPI(api))
  }
  func testCompositorChromeCarriesOneImmutableTitleAndPerFrameStyle() throws {
    let context = try XCTUnwrap(CGContext(data: nil, width: 64, height: 72, bitsPerComponent: 8,
      bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    let image = try XCTUnwrap(context.makeImage())
    var style = NativeBrowserPaneChrome(titleImage: image, imageScale: 2, headerHeight: 36,
      cornerRadius: 8, borderWidth: 1, backgroundARGB: 0xffffffff, borderARGB: 0xff888888)
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.paneAPI)
    defer { try? client.close() }
    func styled() -> [NativeBrowserPaneFrame] {
      frames.map { .init(tabID: $0.tabID, frame: $0.frame, chrome: style) }
    }
    let drag = try NativeBrowserPaneDrag(client: client, frames: styled(), expecting: client.readSnapshot())
    let pointer = fake.paneDrag.frames[0].title_image
    XCTAssertNotNil(pointer)
    XCTAssertEqual(fake.paneDrag.frames[0].header_height, 36)
    XCTAssertEqual(fake.paneDrag.frames[0].image_scale, 2)
    style.borderWidth = 2; style.highlightARGB = 0x290078ff
    try drag.update(styled())
    XCTAssertEqual(fake.paneDrag.frames[0].title_image, pointer, "Reuse title artwork during motion")
    XCTAssertEqual(fake.paneDrag.frames[0].border_width, 2)
    XCTAssertEqual(fake.paneDrag.frames[0].highlight_argb, style.highlightARGB)
    drag.cancel()
  }
  func testPreparationReadinessDoesNotCommitAndCanBeCancelled() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.paneAPI)
    defer { try? client.close() }
    let drag = try NativeBrowserPaneDrag(client: client, frames: frames, expecting: client.readSnapshot())
    fake.paneDrag.prepareStatus = UInt32(ELECTRON_NATIVE_BROWSER_BUSY)
    XCTAssertFalse(try drag.isPrepared(frames))
    XCTAssertTrue(drag.active); XCTAssertNil(fake.paneDrag.move)
    fake.paneDrag.prepareStatus = 0
    XCTAssertTrue(try drag.isPrepared(frames))
    drag.cancel(); drag.cancel()
    XCTAssertEqual(fake.paneDrag.phases, [0,4,4,2])
  }
  let frames = (1...3).map { NativeBrowserPaneFrame(tabID: Int32($0), frame: CGRect(x: $0 * 100, y: 50, width: 100, height: 200)) }
  func testSingletonLeaseCancelsCleanlyBeforeSubsequentTwoPaneSwap() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.paneAPI)
    defer { try? client.close() }
    let snapshot = try client.readSnapshot()
    XCTAssertThrowsError(try NativeBrowserPaneDrag(client: client, frames: [], expecting: snapshot))
    let single = try NativeBrowserPaneDrag(client: client, frames: [frames[0]], expecting: snapshot)
    XCTAssertTrue(try single.isPrepared([frames[0]]))
    try single.update([frames[0]])
    single.cancel(); single.cancel()
    XCTAssertEqual(fake.paneDrag.phases, [0, 4, 1, 2])
    fake.paneDrag.phases.removeAll()
    let pair = Array(frames.prefix(2))
    let drag = try NativeBrowserPaneDrag(client: client, frames: pair, expecting: snapshot)
    try drag.update(pair)
    _ = try drag.commit(source: 1, target: 2, zone: 0)
    XCTAssertTrue(try drag.finish(pair))
    XCTAssertEqual(fake.paneDrag.phases, [0, 1, 3])
    XCTAssertEqual(fake.paneDrag.frames.count, 2)
  }
  func testOneCommitExactFencesAndReadinessBeforeCleanup() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.paneAPI)
    defer { try? client.close() }
    let snapshot = try client.readSnapshot()
    let drag = try NativeBrowserPaneDrag(client: client, frames: frames, expecting: snapshot)
    try drag.update(frames)
    XCTAssertNil(fake.paneDrag.move)
    XCTAssertEqual(fake.paneDrag.phases, [0,1])
    _ = try drag.commit(source: 1, target: 3, zone: 0)
    XCTAssertEqual(fake.paneDrag.move?.expected_model_revision, snapshot.modelRevision)
    XCTAssertEqual(fake.paneDrag.move?.expected_layout_revision, snapshot.layoutRevision)
    XCTAssertEqual(fake.paneDrag.move?.command_id, 2)
    XCTAssertThrowsError(try drag.commit(source: 1, target: 3, zone: 0))
    fake.paneDrag.finishStatus = UInt32(ELECTRON_NATIVE_BROWSER_BUSY)
    XCTAssertFalse(try drag.finish(frames)); XCTAssertTrue(drag.active)
    fake.paneDrag.finishStatus = 0
    XCTAssertTrue(try drag.finish(frames)); XCTAssertFalse(drag.active)
    drag.cancel()
    XCTAssertEqual(fake.paneDrag.phases, [0,1,3,3])
  }
  func testInvalidGeometryDoesNotReachBridgeAndCancellationIsOnceOnly() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.paneAPI)
    defer { try? client.close() }
    XCTAssertThrowsError(try NativeBrowserPaneDrag(client: client, frames: [frames[0],frames[0],frames[1]], expecting: client.readSnapshot()))
    XCTAssertTrue(fake.paneDrag.phases.isEmpty)
    let drag = try NativeBrowserPaneDrag(client: client, frames: frames, expecting: client.readSnapshot())
    XCTAssertThrowsError(try drag.update([.init(tabID: 1, frame: CGRect(x: Double.nan, y: 0, width: 100, height: 100)),frames[1],frames[2]]))
    drag.cancel(); drag.cancel()
    XCTAssertEqual(fake.paneDrag.phases, [0,2])
    XCTAssertNil(fake.paneDrag.move)
  }
  func testRejectedMoveNeverBecomesAcceptedAndForeignSnapshotFails() throws {
    let fake = FakeBrowser(), other = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.paneAPI)
    let second = try NativeBrowserClient(nativeContentView: other.nativeView, api: FakeBrowser.paneAPI)
    defer { try? client.close(); try? second.close() }
    XCTAssertThrowsError(try NativeBrowserPaneDrag(client: client, frames: frames, expecting: second.readSnapshot()))
    let drag = try NativeBrowserPaneDrag(client: client, frames: frames, expecting: client.readSnapshot())
    fake.paneDrag.moveStatus = UInt32(ELECTRON_NATIVE_BROWSER_STALE_REVISION)
    XCTAssertThrowsError(try drag.commit(source: 1, target: 3, zone: 0))
    XCTAssertFalse(drag.committed)
    XCTAssertThrowsError(try drag.finish(frames))
    drag.cancel()
  }
  func testOlderCornerExtensionStillLoadsWithoutPaneExtension() throws {
    var api = FakeBrowser.roundedViewportAPI
    api.struct_size = UInt32(MemoryLayout<ElectronNativeBrowserAPIv1>.offset(of: \.move_pane)!)
    XCTAssertFalse(NativeBrowserClient.hasPaneAPI(api))
    let fake = FakeBrowser(), client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: api)
    try client.close()
  }
  func testDroppingAnUnfinishedLeaseReleasesSurfaces() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.paneAPI)
    defer { try? client.close() }
    var drag: NativeBrowserPaneDrag? = try NativeBrowserPaneDrag(client: client, frames: frames, expecting: client.readSnapshot())
    weak var released = drag
    drag = nil
    XCTAssertNil(released)
    XCTAssertEqual(fake.paneDrag.phases, [0,2])
  }
  func testSixteenPaneLimitIsEnforcedBeforeCallingNative() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.paneAPI)
    defer { try? client.close() }
    let batch = (1...16).map { NativeBrowserPaneFrame(tabID: Int32($0),
      frame: CGRect(x: ($0 % 4) * 200, y: ($0 / 4) * 150, width: 200, height: 150)) }
    let snapshot = try client.readSnapshot()
    let oversized = batch + [.init(tabID: 17, frame: batch[0].frame)]
    XCTAssertThrowsError(try NativeBrowserPaneDrag(client: client, frames: oversized, expecting: snapshot))
    XCTAssertTrue(fake.paneDrag.phases.isEmpty)
    let drag = try NativeBrowserPaneDrag(client: client, frames: batch, expecting: snapshot)
    XCTAssertEqual(fake.paneDrag.frames.count, 16)
    XCTAssertThrowsError(try drag.update(oversized))
    XCTAssertEqual(fake.paneDrag.phases, [0])
    try drag.update(batch)
    drag.cancel()
    XCTAssertEqual(fake.paneDrag.phases, [0,1,2])
    XCTAssertThrowsError(try drag.update(batch))
  }
}
