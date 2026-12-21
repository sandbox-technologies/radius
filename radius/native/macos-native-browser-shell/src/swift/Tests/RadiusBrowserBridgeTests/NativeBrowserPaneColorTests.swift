import CElectronNativeBrowser
import XCTest
@testable import ElectronBrowser

@MainActor
final class NativeBrowserPaneColorTests: XCTestCase {
  func testPaintChannelIsIndependentAndStopsBeforeContextRelease() throws {
    let fake = FakeBrowser()
    var api = FakeBrowser.api
    api.capabilities |= UInt64(ELECTRON_NATIVE_BROWSER_CAP_PANE_COLORS)
    api.observe_pane_colors = { host, ids, count, callback, context in
      let fake = FakeBrowser.from(host)
      fake.paneColorIDs = Array(UnsafeBufferPointer(start: ids, count: Int(count)))
      fake.paneColorObserver = callback; fake.paneColorContext = context
      return UInt32(ELECTRON_NATIVE_BROWSER_OK)
    }
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: api)
    var received: [NativeBrowserPaneColor] = []
    client.onPaneColor = { received.append($0) }
    try client.observePaneColors(tabIDs: [100, 200])
    XCTAssertEqual(fake.paneColorIDs, [100, 200])
    XCTAssertNotNil(fake.catalogObserver)
    var value = ElectronNativeBrowserPaneColorV1(web_contents_id: 200, argb: 0xff102030,
      generation: 7, sequence: 11, valid: 1, reserved: 0)
    fake.paneColorObserver?(fake.paneColorContext, &value)
    XCTAssertEqual(received.first?.argb, 0xff102030)
    XCTAssertEqual(received.first?.tabID, 200)
    value.valid = 0; value.sequence += 1
    fake.paneColorObserver?(fake.paneColorContext, &value)
    XCTAssertNil(received.last?.argb)
    XCTAssertEqual(fake.activations, 0)
    XCTAssertEqual(fake.catalogCopies, 0)
    try client.observePaneColors(tabIDs: [])
    XCTAssertTrue(fake.paneColorIDs.isEmpty)
    try client.close()
    XCTAssertNil(fake.paneColorContext)
    XCTAssertNil(fake.paneColorObserver)
  }
  func testMissingRuntimeCapabilityFailsExplicitly() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.api)
    defer { try? client.close() }
    XCTAssertThrowsError(try client.observePaneColors(tabIDs: [100])) {
      XCTAssertEqual($0 as? NativeBrowserClientError, .missingCapability)
    }
  }
  func testAppendingColorABIStillAcceptsExistingPaneDragRuntime() throws {
    var api = FakeBrowser.paneAPI
    api.struct_size = UInt32(MemoryLayout<ElectronNativeBrowserAPIv1>.offset(of: \.observe_pane_colors)!)
    XCTAssertTrue(NativeBrowserClient.hasPaneAPI(api))
    api.struct_size -= 1
    XCTAssertFalse(NativeBrowserClient.hasPaneAPI(api))
  }
}
