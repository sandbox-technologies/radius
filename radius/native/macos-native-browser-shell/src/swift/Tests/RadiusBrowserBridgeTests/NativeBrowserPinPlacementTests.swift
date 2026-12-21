import CElectronNativeBrowser
import Foundation
import XCTest
@testable import ElectronBrowser
@testable import RadiusNativeTabs

final class NativeBrowserPinPlacementTests: XCTestCase {
  private func observation(allPinned: Bool = false) throws -> NativeBrowserWindowObservation {
    let snapshot = NativeBrowserSnapshot(.init(model_revision:100,layout_revision:20,
      window_session_id:3,active_web_contents_id:100,tab_count:5,reserved:0),owner:UUID(),presentationRevision:30)
    let split = NativeBrowserToken(.init(high:9,low:8))
    let tabs = (100...104).map { id in NativeBrowserTab(webContentsID:Int32(id),
      flags: id <= 102 || allPinned ? [.pinned] : [],group:nil,split:id <= 101 ? split : nil,
      title:"Fixture",url:"about:blank") }
    func id(_ name: String) -> NativeBrowserLayoutID { .init(value:name,utf8:Data(name.utf8)) }
    let nodes: [NativeBrowserLayoutNode] = [
      .init(id:id("split"),metadataJSON:nil,kind:.horizontal,webContentsID:nil,
        children:[.init(nodeIndex:1,size:2),.init(nodeIndex:2,size:3)]),
      .init(id:id("100"),metadataJSON:nil,kind:.leaf,webContentsID:100,children:[]),
      .init(id:id("101"),metadataJSON:nil,kind:.leaf,webContentsID:101,children:[]),
      .init(id:id("102"),metadataJSON:nil,kind:.leaf,webContentsID:102,children:[]),
      .init(id:id("103"),metadataJSON:nil,kind:.leaf,webContentsID:103,children:[]),
      .init(id:id("104"),metadataJSON:nil,kind:.leaf,webContentsID:104,children:[])]
    let layout = NativeBrowserLayout(snapshot:snapshot,slots:[0,3,4,5].map {
      .init(id:id("slot-\($0)"),metadataJSON:nil,rootNodeIndex:$0)
    },nodes:nodes,activeSlotIndex:0,focusedNodeIndex:1,tabIDsInOrder:tabs.map(\.webContentsID))
    let navigation = NativeBrowserNavigation(snapshot:snapshot,webContentsID:100,navigationRevision:4,
      presentationRevision:30,document:nil,flags:[],currentIndex:nil,committedIndex:nil,pendingIndex:nil,
      pendingEntryID:nil,committedURL:"",visibleURL:"about:blank",pendingURL:"",entries:[])
    return try .init(catalog:.init(snapshot:snapshot,tabs:tabs,groups:[]),activeNavigation:navigation,layout:layout)
  }

  func testPinnedTileCutTranslatesToWholeNativeSplitLeafCount() throws {
    let shown = try observation()
    for (tile,index) in [(0,0),(1,2),(2,3)] {
      let value = try RadiusNativePinPlacement.make(tabID:103,ids:[103],targetID:100,targetGroup:nil,
        pinned:true,tileIndex:tile,position:.after,shown:shown)
      XCTAssertEqual(value.id,103);XCTAssertEqual(value.index,Int32(index))
    }
    XCTAssertEqual(shown.catalog.tabs.map(\.webContentsID),[100,101,102,103,104])
  }

  func testUnpinUsesAfterRemovalAnchorAndWholeMovingCollection() throws {
    let shown = try observation()
    let value = try RadiusNativePinPlacement.make(tabID:101,ids:[100,101],targetID:104,targetGroup:nil,
      pinned:false,tileIndex:nil,position:.after,shown:shown)
    XCTAssertEqual(value.id,101);XCTAssertEqual(value.index,3)
    XCTAssertThrowsError(try RadiusNativePinPlacement.make(tabID:101,ids:[101],targetID:104,targetGroup:nil,
      pinned:false,tileIndex:nil,position:.after,shown:shown))
  }

  func testEmptyNormalRegionUsesVerifiedSourcePlaceholder() throws {
    let shown = try observation(allPinned:true)
    let value = try RadiusNativePinPlacement.make(tabID:100,ids:[100,101],targetID:100,targetGroup:nil,
      pinned:false,tileIndex:nil,position:.after,shown:shown)
    XCTAssertEqual(value.index,3)
    XCTAssertThrowsError(try RadiusNativePinPlacement.make(tabID:100,ids:[100,101],targetID:100,targetGroup:nil,
      pinned:false,tileIndex:nil,position:.after,shown:observation()))
  }

  func testGroupMixedCollectionStaleAndInvalidTileRequestsReject() throws {
    let shown = try observation()
    for tile: Int? in [nil,-1,3] {
      XCTAssertThrowsError(try RadiusNativePinPlacement.make(tabID:103,ids:[103],targetID:100,targetGroup:nil,
        pinned:true,tileIndex:tile,position:.after,shown:shown))
    }
    XCTAssertThrowsError(try RadiusNativePinPlacement.make(tabID:103,ids:[103,104],targetID:100,targetGroup:nil,
      pinned:true,tileIndex:0,position:.after,shown:shown))
    XCTAssertThrowsError(try RadiusNativePinPlacement.make(tabID:103,ids:[103],targetID:100,targetGroup:"group",
      pinned:true,tileIndex:0,position:.after,shown:shown))
    XCTAssertThrowsError(try RadiusNativePinPlacement.make(tabID:999,ids:[999],targetID:100,targetGroup:nil,
      pinned:true,tileIndex:0,position:.after,shown:shown))
  }
}
