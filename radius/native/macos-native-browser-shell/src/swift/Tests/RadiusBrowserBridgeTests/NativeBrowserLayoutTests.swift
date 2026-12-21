import CElectronNativeBrowser
import Foundation
import XCTest
@testable import ElectronBrowser

final class FakeLayoutControls {
  var status = UInt32(ELECTRON_NATIVE_BROWSER_OK)
  var copies = 0, releases = 0
  var mutate: ((FakeLayout) -> Void)?
  var onRelease: (() -> Void)?
}

// Owned C transport fixture; no simulated browser mutations or normalization.
final class FakeLayout {
  let view = UnsafeMutablePointer<ElectronNativeBrowserLayoutViewV1>.allocate(capacity: 1)
  let slots = UnsafeMutablePointer<ElectronNativeBrowserLayoutSlotV1>.allocate(capacity: 2)
  let nodes = UnsafeMutablePointer<ElectronNativeBrowserLayoutNodeV1>.allocate(capacity: 5)
  let children = UnsafeMutablePointer<ElectronNativeBrowserLayoutChildV1>.allocate(capacity: 4)
  let bytes = UnsafeMutablePointer<UInt8>.allocate(capacity: 4096)
  var onRelease: (() -> Void)?
  private var length = 0

  func text(_ value: String) -> ElectronNativeBrowserTextV1 {
    let data = Array(value.utf8)
    let result = ElectronNativeBrowserTextV1(offset: UInt64(length), length: UInt64(data.count))
    precondition(length + data.count <= 4096)
    for (index, byte) in data.enumerated() { bytes[length + index] = byte }
    length += data.count
    view.pointee.utf8_length = UInt64(length)
    return result
  }

  init(state: ElectronNativeBrowserStateV1, revision: UInt64 = 300, nested: Bool = false) {
    slots.initialize(repeating: .init(), count: 2)
    nodes.initialize(repeating: .init(), count: 5)
    children.initialize(repeating: .init(), count: 4)
    bytes.initialize(repeating: 0, count: 4096)
    view.initialize(to: .init(state: state, presentation_revision: revision,
      slot_count: state.tab_count == 0 ? 0 : (nested ? 1 : 2),
      node_count: state.tab_count == 0 ? 0 : (nested ? 5 : 2), child_count: nested ? 4 : 0,
      utf8_length: 0, slots: slots, nodes: nodes, children: children, utf8: bytes,
      active_slot_index: state.tab_count == 0 ? -1 : (nested || state.active_web_contents_id == 100 ? 0 : 1),
      focused_node_index: state.tab_count == 0 ? -1 : (nested ? 4 : (state.active_web_contents_id == 100 ? 0 : 1))))
    if nested {
      view.pointee.state.tab_count = 3
      view.pointee.state.active_web_contents_id = 102
      slots[0] = .init(id: text("slot-工作"), metadata_json: text("{\"project\":\"test\"}"), root_node_index: 0, reserved: 0)
      nodes[0] = .init(id: text("split-root"), metadata_json: .init(), first_child: 0, child_count: 2, web_contents_id: -1, kind: 1)
      nodes[1] = .init(id: text("cell-é"), metadata_json: text("null"), first_child: 0, child_count: 0, web_contents_id: 100, kind: 0)
      nodes[2] = .init(id: text("split-inner"), metadata_json: .init(), first_child: 2, child_count: 2, web_contents_id: -1, kind: 2)
      nodes[3] = .init(id: text("cell-e\u{301}"), metadata_json: .init(), first_child: 0, child_count: 0, web_contents_id: 101, kind: 0)
      nodes[4] = .init(id: text("cell-third"), metadata_json: .init(), first_child: 0, child_count: 0, web_contents_id: 102, kind: 0)
      children[0] = .init(node_index: 1, has_size: 1, size: 2)
      children[1] = .init(node_index: 2, has_size: 1, size: 3)
      children[2] = .init(node_index: 3, has_size: 0, size: 0)
      children[3] = .init(node_index: 4, has_size: 0, size: 0)
    } else {
      for i in 0..<2 {
        slots[i] = .init(id: text("slot-\(i)"), metadata_json: .init(), root_node_index: UInt32(i), reserved: 0)
        nodes[i] = .init(id: text("cell-\(i)"), metadata_json: .init(), first_child: 0, child_count: 0, web_contents_id: 100 + Int32(i), kind: 0)
      }
    }
  }
  deinit {
    view.deinitialize(count: 1); view.deallocate()
    slots.deinitialize(count: 2); slots.deallocate()
    nodes.deinitialize(count: 5); nodes.deallocate()
    children.deinitialize(count: 4); children.deallocate()
    bytes.deinitialize(count: 4096); bytes.deallocate()
    onRelease?()
  }
}

extension FakeBrowser {
  static func addingLayout(_ original: ElectronNativeBrowserAPIv1) -> ElectronNativeBrowserAPIv1 {
    var api = original
    api.capabilities |= UInt64(ELECTRON_NATIVE_BROWSER_CAP_LAYOUT)
    api.copy_layout = { host, output in
      let fake = FakeBrowser.from(host)
      output?.pointee = nil
      guard fake.layout.status == UInt32(ELECTRON_NATIVE_BROWSER_OK) else { return fake.layout.status }
      fake.layout.copies += 1
      let layout = FakeLayout(state: fake.state, revision: fake.presentationRevision)
      fake.layout.mutate?(layout)
      layout.onRelease = { fake.layout.releases += 1; fake.layout.onRelease?() }
      output?.pointee = OpaquePointer(Unmanaged.passRetained(layout).toOpaque())
      return UInt32(ELECTRON_NATIVE_BROWSER_OK)
    }
    api.layout_view = { pointer in
      UnsafePointer(Unmanaged<FakeLayout>.fromOpaque(UnsafeRawPointer(pointer!)).takeUnretainedValue().view)
    }
    api.release_layout = { pointer in Unmanaged<FakeLayout>.fromOpaque(UnsafeRawPointer(pointer!)).release() }
    return api
  }
}

final class NativeBrowserLayoutTests: XCTestCase {
  private func fixture() -> FakeLayout {
    FakeLayout(state: .init(model_revision: 17, layout_revision: 8, window_session_id: 9,
      active_web_contents_id: 102, tab_count: 3, reserved: 0), nested: true)
  }

  func testLayoutABIIsAppendOnlyWithStableRecords() {
    XCTAssertGreaterThanOrEqual(MemoryLayout<ElectronNativeBrowserAPIv1>.size, 264)
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserAPIv1>.offset(of: \.navigate), 216)
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserAPIv1>.offset(of: \.cancel_navigation), 224)
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserAPIv1>.offset(of: \.copy_layout), 232)
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserAPIv1>.offset(of: \.layout_view), 240)
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserAPIv1>.offset(of: \.release_layout), 248)
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserLayoutSlotV1>.size, 40)
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserLayoutNodeV1>.size, 48)
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserLayoutChildV1>.size, 16)
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserLayoutViewV1>.size, 112)
  }

  func testNestedTopologyWeightsMetadataAndExactUnicodeIdentitySurviveRelease() async throws {
    let wire = try { () -> NativeBrowserLayoutWire in
      let source = fixture()
      let wire = try NativeBrowserLayoutWire(view: source.view.pointee, owner: UUID())
      source.bytes[0] = 0xff
      source.children[0].size = 99
      return wire
    }()
    let value = try await Task.detached { try wire.decode() }.value
    XCTAssertEqual(value.slots.map(\.id.value), ["slot-工作"])
    XCTAssertEqual(value.nodes.map(\.kind), [.horizontal, .leaf, .vertical, .leaf, .leaf])
    XCTAssertEqual(value.nodes[0].children.map(\.nodeIndex), [1, 2])
    XCTAssertEqual(value.nodes[0].children.map(\.size), [2, 3])
    XCTAssertEqual(value.nodes[2].children.map(\.size), [nil, nil])
    XCTAssertEqual(value.tabIDsInOrder, [100, 101, 102])
    XCTAssertEqual(value.focusedNodeIndex, 4)
    XCTAssertEqual(value.activeSlotIndex, 0)
    XCTAssertEqual(value.nodes[1].metadataJSON, "null")
    XCTAssertNil(value.nodes[3].metadataJSON)
    XCTAssertEqual(value.slots[0].metadataJSON, "{\"project\":\"test\"}")
    XCTAssertEqual(value.nodes[1].id.value, value.nodes[3].id.value) // Unicode-equivalent strings.
    XCTAssertNotEqual(value.nodes[1].id, value.nodes[3].id) // Distinct engine byte IDs.
  }

  func testMalformedLayoutCannotBecomeARepairedPartialTree() {
    let mutations: [(FakeLayout) -> Void] = [
      { $0.view.pointee.nodes = nil }, { $0.view.pointee.slots = nil },
      { $0.view.pointee.children = nil }, { $0.view.pointee.utf8 = nil },
      { $0.view.pointee.node_count = UInt64.max }, { $0.view.pointee.child_count = UInt64.max },
      { $0.view.pointee.utf8_length = UInt64.max }, { $0.view.pointee.presentation_revision = 0 },
      { $0.view.pointee.state.reserved = 1 }, { $0.slots[0].reserved = 1 },
      { $0.slots[0].root_node_index = UInt32.max }, { $0.nodes[0].kind = 8 },
      { $0.nodes[0].child_count = 1 }, { $0.nodes[0].first_child = UInt32.max },
      { $0.nodes[0].web_contents_id = 100 }, { $0.nodes[1].web_contents_id = -1 },
      { $0.nodes[1].child_count = 2 }, { $0.nodes[1].id = $0.nodes[3].id },
      { $0.nodes[1].id.length = UInt64.max }, { $0.nodes[1].metadata_json.offset = UInt64.max },
      { $0.bytes[0] = 0xff }, { $0.children[0].node_index = 0 }, // cycle
      { $0.children[1].node_index = 1 }, // alias/unreachable
      { $0.children[2].node_index = UInt32.max }, { $0.children[0].has_size = 2 },
      { $0.children[0].size = .infinity }, { $0.children[0].size = .nan },
      { $0.children[0].size = 0 }, { $0.children[2].size = 1 },
      { $0.children[0].has_size = 0; $0.children[0].size = 0 }, // mixed size presence
      { $0.nodes[3].web_contents_id = 100 }, { $0.nodes[2].first_child = 0 },
      { $0.view.pointee.focused_node_index = 2 }, // split isn't an input owner
      { $0.view.pointee.active_slot_index = -1 }, { $0.view.pointee.active_slot_index = 2 },
      { $0.view.pointee.state.active_web_contents_id = 100 }, { $0.view.pointee.state.tab_count = 4 }
    ]
    for mutate in mutations {
      let source = fixture(); mutate(source)
      XCTAssertThrowsError(try NativeBrowserLayoutWire(view: source.view.pointee, owner: UUID()).decode()) {
        XCTAssertEqual($0 as? NativeBrowserClientError, .invalidABI)
      }
    }
  }

  @MainActor func testMissingLayoutCapabilityFailsWithoutCopies() async throws {
    let fake = FakeBrowser()
    for change: (inout ElectronNativeBrowserAPIv1) -> Void in [
      { $0.capabilities &= ~UInt64(ELECTRON_NATIVE_BROWSER_CAP_LAYOUT) },
      { $0.copy_layout = nil }, { $0.layout_view = nil }, { $0.release_layout = nil }
    ] {
      var api = FakeBrowser.addingLayout(FakeBrowser.api); change(&api)
      let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: api)
      do { _ = try await client.readLayout(); XCTFail("missing layout accepted") }
      catch { XCTAssertEqual(error as? NativeBrowserClientError, .missingCapability) }
      try client.close()
    }
    XCTAssertEqual(fake.layout.copies, 0)
  }

  @MainActor func testCopyReleaseErrorAndCloseDuringDecode() async throws {
    let fake = FakeBrowser(); fake.state.tab_count = 2
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.addingLayout(FakeBrowser.api))
    let value = try await client.readLayout()
    XCTAssertEqual(value.tabIDsInOrder, [100, 101])
    XCTAssertEqual(fake.layout.copies, 1); XCTAssertEqual(fake.layout.releases, 1)
    fake.layout.status = UInt32(ELECTRON_NATIVE_BROWSER_LIMIT_EXCEEDED)
    do { _ = try await client.readLayout(); XCTFail("limit error dropped") }
    catch { XCTAssertEqual((error as? NativeBrowserFailure)?.code, UInt32(ELECTRON_NATIVE_BROWSER_LIMIT_EXCEEDED)) }
    fake.layout.status = UInt32(ELECTRON_NATIVE_BROWSER_OK)
    fake.layout.onRelease = { try? client.close() }
    do { _ = try await client.readLayout(); XCTFail("delivered after close") }
    catch { XCTAssertEqual(error as? NativeBrowserClientError, .closed) }
    fake.layout.onRelease = nil
    XCTAssertEqual(fake.layout.releases, 2)
  }

  func testCancellationRejectsOwnedDecode() async throws {
    let source = fixture()
    let wire = try NativeBrowserLayoutWire(view: source.view.pointee, owner: UUID())
    let task = Task { withUnsafeCurrentTask { $0?.cancel() }; return try wire.decode() }
    do { _ = try await task.value; XCTFail("cancelled decode delivered") }
    catch { XCTAssertTrue(error is CancellationError) }
  }

  func testNewEmptyEngineWindowPreservesZeroRevisions() throws {
    let source = FakeLayout(state: .init(model_revision: 0, layout_revision: 0,
      window_session_id: 9, active_web_contents_id: -1, tab_count: 0, reserved: 0), revision: 0)
    let value = try NativeBrowserLayoutWire(view: source.view.pointee, owner: UUID()).decode()
    XCTAssertEqual(value.snapshot.modelRevision, 0)
    XCTAssertEqual(value.snapshot.layoutRevision, 0)
    XCTAssertEqual(value.snapshot.presentationRevision, 0)
    XCTAssertTrue(value.slots.isEmpty)
    XCTAssertTrue(value.nodes.isEmpty)
    XCTAssertNil(value.activeSlotIndex)
  }
}
