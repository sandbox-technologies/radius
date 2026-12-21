import CElectronNativeBrowser
import Foundation
import XCTest
@testable import ElectronBrowser
@testable import RadiusSessionPersistence

func sessionSurfacePolicy() throws -> NativeSessionSurfacePolicy {
  // Repository configuration only, never an installed browser or profile.
  var root = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
  while root.lastPathComponent != "radius" && root.path != "/" { root.deleteLastPathComponent() }
  guard root.lastPathComponent == "radius" else { throw NativeSessionPersistenceError.invalidSurfaceManifest }
  return try .init(manifestData: Data(contentsOf: root.appendingPathComponent("src/shared/radius-core-surfaces/surfaces.json")))
}

final class NativeSessionPersistenceTests: XCTestCase {
  typealias Product = NativeSessionProductSnapshot
  func fixture(privateMode: Bool = false, warnings: NativeBrowserSessionCaptureWarnings = []) throws -> (NativeBrowserSessionCapture,Product) {
    let snapshot = NativeBrowserSnapshot(.init(model_revision: 9_007_199_254_740_997,
      layout_revision: 7,window_session_id: 71,active_web_contents_id: 10,tab_count: 4,reserved: 0),
      owner: UUID(),presentationRevision: 53)
    var tabs = (0..<4).map { NativeBrowserRestorationSession.Tab(id:.init("tab-\($0)"),url:"https://example.test/\($0)") }
    tabs[0].pinned = true; tabs[0].metadataJSON = #"{"electronPersistentTab":{"id":"pin","kind":"pinned"},"radius":{"chat":{"conversationId":"sidechat-must-not-save"}}}"#
    tabs[1].groupId = .init("native-group-88"); tabs[2].groupId = .init("native-group-88")
    tabs[3].url = "radius://chat/?id=conversation"; tabs[3].groupId = .init("native-group-99")
    tabs[3].openerTabId = .init("tab-2")
    tabs[3].navigationHistory = .init(entries:[.init(url:"chrome://settings/"),.init(url:"radius://chat/?id=conversation")],activeIndex:1)
    var agent = NativeBrowserRestorationSession.Group(id:.init("native-group-88"))
    agent.nativeGroupId = 88; agent.tabIds = [.init("tab-1"),.init("tab-2")]
    var project = NativeBrowserRestorationSession.Group(id:.init("native-group-99"))
    project.nativeGroupId = 99; project.tabIds = [.init("tab-3")]; project.title = "Native title"
    project.metadataJSON = #"{"unknown":900719925474099312345,"radius":{"other":true}}"#
    var session = NativeBrowserRestorationSession(tabs:tabs); session.groups = [agent,project]; session.activeTabId = .init("tab-0")
    session.layout = .init(slots:[
      .init(id:.init("pin"),root:.leaf(id:.init("pin-cell"),tabId:.init("tab-0"))),
      .init(id:.init("agent"),root:.split(id:.init("split"),axis:.horizontal,children:[
        .leaf(id:.init("owned"),tabId:.init("tab-1")),.leaf(id:.init("borrowed"),tabId:.init("tab-2"),metadataJSON:"null")],sizes:[0.3,0.7])),
      .init(id:.init("chat"),root:.leaf(id:.init("chat-cell"),tabId:.init("tab-3")))])
    session.layout?.activeSlotId = .init("pin"); session.layout?.focusedCellId = .init("pin-cell")
    let capture = NativeBrowserSessionCapture(snapshot:snapshot,webContentsIDs:[10,11,12,13],session:session,
      isOffTheRecord:privateMode,warnings:warnings,savedData:try session.encodeForPreparation())
    let agentFacts = Product.Group(nativeGroupID:88,id:.init("agent"),name:"Agent",kind:.agent,pinned:false,managed:true,createdAt:1)
    var projectFacts = Product.Group(nativeGroupID:99,id:.init("project"),name:"Project",kind:.projectChat,pinned:false,managed:true,createdAt:2)
    projectFacts.projectID = .init("/synthetic/project")
    var chat = Product.ChatPage(conversationId:"conversation"); chat.scopeId = "scope"; chat.projectPath = "/synthetic/project"
    let product = Product(engineSnapshot:snapshot,revision:8,profileID:.init("profile"),windowID:.init("window"),
      offTheRecord:false,tabs:[.init(webContentsID:10,ownership:.user),.init(webContentsID:11,ownership:.ownedByAgent),
        .init(webContentsID:12,ownership:.borrowedByAgent),.init(webContentsID:13,ownership:.user,chatPage:chat)],
      groups:[agentFacts,projectFacts])
    return (capture,product)
  }
  func changed(_ p: Product, engine: NativeBrowserSnapshot? = nil, revision: UInt64? = nil,
               privateMode: Bool? = nil, tabs: [Product.Tab]? = nil, groups: [Product.Group]? = nil) -> Product {
    .init(engineSnapshot:engine ?? p.engineSnapshot,revision:revision ?? p.revision,profileID:p.profileID,
      windowID:p.windowID,offTheRecord:privateMode ?? p.offTheRecord,tabs:tabs ?? p.tabs,groups:groups ?? p.groups)
  }
  func testProductPolicyExcludesOwnedTabsButRetainsBorrowedWithoutAgentGroups() async throws {
    let (capture, product) = try fixture()
    let value = try await NativeSessionPersistencePreparation.prepare(capture,product:product,surfacePolicy:sessionSurfacePolicy())
    XCTAssertEqual(value.retainedWebContentsIDs,[10,12,13])
    XCTAssertEqual(value.session.tabs.map(\.id),[.init("tab-0"),.init("tab-1"),.init("tab-2")])
    XCTAssertEqual(value.session.tabs[0].pinned,true)
    XCTAssertFalse(value.session.tabs[0].metadataJSON?.contains("sidechat") ?? true)
    XCTAssertTrue(value.session.tabs[0].metadataJSON?.contains("electronPersistentTab") ?? false)
    XCTAssertNil(value.session.tabs[1].groupId)
    XCTAssertEqual(value.session.tabs[2].groupId,.init("native-group-99"))
    XCTAssertEqual(value.session.tabs[2].openerTabId,.init("tab-1"))
    XCTAssertEqual(value.session.groups?.count,1)
    XCTAssertEqual(value.session.groups?.first?.title,"Native title")
    XCTAssertTrue(value.session.groups?.first?.metadataJSON?.contains("900719925474099312345") ?? false)
    XCTAssertEqual(value.session.tabs[2].navigationHistory?.entries[0].url,"radius://settings/")
    XCTAssertEqual(value.session.tabs[2].navigationHistory?.activeIndex,1)
    XCTAssertTrue(value.session.tabs[2].metadataJSON?.contains("coreSurface") ?? false)
    guard case let .leaf(id,tab,metadata) = value.session.layout!.slots[1].root else { return XCTFail("excluded split child survived") }
    XCTAssertEqual(id,.init("borrowed")); XCTAssertEqual(tab,.init("tab-1")); XCTAssertEqual(metadata,"null")
    XCTAssertEqual(value.sourceSnapshot,capture.snapshot); XCTAssertEqual(value.productRevision,8)
    XCTAssertEqual(capture.session.tabs.count,4); XCTAssertEqual(capture.session.groups?.count,2)
  }
  func testPrivateAndUnacknowledgedWarningsCannotProducePersistenceCandidate() async throws {
    let policy = try sessionSurfacePolicy()
    for fromEngine in [false,true] {
      let (capture, product) = try fixture(privateMode:fromEngine)
      do { _ = try await NativeSessionPersistencePreparation.prepare(capture,product:changed(product,privateMode:!fromEngine),surfacePolicy:policy); XCTFail() }
      catch { XCTAssertEqual(error as? NativeSessionPersistenceError,.privateSession) }
    }
    let (capture, product) = try fixture(warnings:[.postHistory,.externalOpener])
    do { _ = try await NativeSessionPersistencePreparation.prepare(capture,product:product,surfacePolicy:policy,acknowledging:.postHistory); XCTFail() }
    catch { XCTAssertEqual(error as? NativeSessionPersistenceError,.unacknowledgedCaptureWarnings(NativeBrowserSessionCaptureWarnings.externalOpener.rawValue)) }
    let value = try await NativeSessionPersistencePreparation.prepare(capture,product:product,surfacePolicy:policy,acknowledging:[.postHistory,.externalOpener])
    XCTAssertEqual(value.acknowledgedWarnings,capture.warnings)
  }
  func testMissingDuplicateForeignAndUnversionedProductFactsAreRejected() async throws {
    let (capture, product) = try fixture(), policy = try sessionSurfacePolicy()
    let (_, foreign) = try fixture()
    for bad in [changed(product,tabs:Array(product.tabs.dropLast())),
                changed(product,tabs:product.tabs+[product.tabs[0]]),changed(product,groups:[]),
                changed(product,engine:foreign.engineSnapshot),changed(product,revision:0)] {
      do { _ = try await NativeSessionPersistencePreparation.prepare(capture,product:bad,surfacePolicy:policy); XCTFail() } catch {}
    }
  }
  func testChatPageBindingMustMatchPageAndCannotBeAppliedToAWebsite() async throws {
    let (capture, product) = try fixture(), policy = try sessionSurfacePolicy()
    for index in [0,3] {
      var tabs = product.tabs; tabs[index] = .init(webContentsID:tabs[index].webContentsID,ownership:.user,
        chatPage:.init(conversationId:"different"))
      do { _ = try await NativeSessionPersistencePreparation.prepare(capture,product:changed(product,tabs:tabs),surfacePolicy:policy); XCTFail() }
      catch { XCTAssertEqual(error as? NativeSessionPersistenceError,.invalidProductMetadata) }
    }
    var missing = product.tabs; missing[3] = .init(webContentsID:13,ownership:.user)
    do { _ = try await NativeSessionPersistencePreparation.prepare(capture,product:changed(product,tabs:missing),surfacePolicy:policy); XCTFail() }
    catch { XCTAssertEqual(error as? NativeSessionPersistenceError,.incompleteProductSnapshot) }
  }
  func testProductFactOrderingCannotReorderNativeSavedTabsOrGroups() async throws {
    let (capture, product) = try fixture(), policy = try sessionSurfacePolicy()
    let original = try await NativeSessionPersistencePreparation.prepare(capture,product:product,surfacePolicy:policy)
    let reordered = try await NativeSessionPersistencePreparation.prepare(capture,
      product:changed(product,tabs:Array(product.tabs.reversed()),groups:Array(product.groups.reversed())),surfacePolicy:policy)
    XCTAssertEqual(original.encodedSession,reordered.encodedSession)
    XCTAssertEqual(original.retainedWebContentsIDs,reordered.retainedWebContentsIDs)
  }
  func testCancellationProducesNoCandidate() async throws {
    let (capture, product) = try fixture(), policy = try sessionSurfacePolicy()
    let task = Task {
      withUnsafeCurrentTask { $0?.cancel() }
      return try await NativeSessionPersistencePreparation.prepare(capture,product:product,surfacePolicy:policy)
    }
    do { _ = try await task.value; XCTFail() } catch { XCTAssertTrue(error is CancellationError) }
  }

  func alteredCapture(_ capture: NativeBrowserSessionCapture, session: NativeBrowserRestorationSession) throws -> NativeBrowserSessionCapture {
    .init(snapshot:capture.snapshot,webContentsIDs:capture.webContentsIDs,session:session,
      isOffTheRecord:capture.isOffTheRecord,warnings:capture.warnings,savedData:try session.encodeForPreparation())
  }
  func testEmptyProjectDeduplicationRetainsOneExplicitNativeEmptyRecord() async throws {
    let (capture, product) = try fixture(); var session = capture.session, facts = product.groups
    for (nativeID,projectID) in [(Int32(100),"/synthetic/project"),(101,"/synthetic/empty"),(102,"/synthetic/empty")] {
      var group = NativeBrowserRestorationSession.Group(id:.init("native-group-\(nativeID)"))
      group.nativeGroupId = nativeID; group.tabIds = []; group.preserveWhenEmpty = true; group.orderIndex = nativeID
      session.groups!.append(group)
      var fact = Product.Group(nativeGroupID:nativeID,id:.init("saved-\(nativeID)"),name:"Empty",kind:.projectChat,pinned:false,managed:true,createdAt:1)
      fact.projectID = .init(projectID); facts.append(fact)
    }
    let value = try await NativeSessionPersistencePreparation.prepare(alteredCapture(capture,session:session),
      product:changed(product,groups:facts),surfacePolicy:sessionSurfacePolicy())
    XCTAssertEqual(value.session.groups?.map(\.id),[.init("native-group-99"),.init("native-group-101")])
    XCTAssertNil(value.session.groups?.last?.nativeGroupId)
    XCTAssertEqual(value.session.groups?.last?.preserveWhenEmpty,true)
    XCTAssertEqual(value.session.groups?.last?.orderIndex,101)
  }
  func testExcludingActiveAndAllTabsDoesNotInventAnActiveTabOrLoseProjectIdentity() async throws {
    let (capture, product) = try fixture()
    var facts = product.tabs; facts[0] = .init(webContentsID:10,ownership:.ownedByAgent)
    let value = try await NativeSessionPersistencePreparation.prepare(capture,product:changed(product,tabs:facts),surfacePolicy:sessionSurfacePolicy())
    XCTAssertNil(value.session.activeTabId)
    XCTAssertEqual(value.session.layout?.activeSlotId,.init("agent"))
    XCTAssertEqual(value.session.layout?.focusedCellId,.init("borrowed"))
    let all = product.tabs.map { Product.Tab(webContentsID:$0.webContentsID,ownership:.ownedByAgent) }
    let empty = try await NativeSessionPersistencePreparation.prepare(capture,product:changed(product,tabs:all),surfacePolicy:sessionSurfacePolicy())
    XCTAssertTrue(empty.session.tabs.isEmpty); XCTAssertNil(empty.session.activeTabId)
    XCTAssertTrue(empty.session.layout?.slots.isEmpty == true)
    XCTAssertEqual(empty.session.groups?.map(\.id),[.init("native-group-99")])
    XCTAssertEqual(empty.session.groups?.first?.preserveWhenEmpty,true)
  }
  func testAmbiguousCaptureAndMissingLayoutFailRatherThanRepairing() async throws {
    let (capture, product) = try fixture(), policy = try sessionSurfacePolicy()
    var duplicate = capture.session; duplicate.groups!.append(duplicate.groups![0])
    var missing = capture.session; missing.layout = nil
    for session in [duplicate,missing] {
      do { _ = try await NativeSessionPersistencePreparation.prepare(alteredCapture(capture,session:session),product:product,surfacePolicy:policy); XCTFail() }
      catch { XCTAssertEqual(error as? NativeSessionPersistenceError,.incompleteProductSnapshot) }
    }
  }
  func testPinnedProductPlacementAndAggregateMetadataBudgetAreRequired() async throws {
    let (capture, product) = try fixture(), policy = try sessionSurfacePolicy()
    var groups = product.groups; groups[1].pinned = true
    do { _ = try await NativeSessionPersistencePreparation.prepare(capture,product:changed(product,groups:groups),surfacePolicy:policy); XCTFail() }
    catch { XCTAssertEqual(error as? NativeSessionPersistenceError,.invalidProductMetadata) }
    groups[1].persistentPlacement = .init(sectionRank:0,sectionOrder:3)
    let value = try await NativeSessionPersistencePreparation.prepare(capture,product:changed(product,groups:groups),surfacePolicy:policy)
    XCTAssertTrue(value.session.groups?.first?.metadataJSON?.contains(#""electronPersistentTabGroupPlacement":{"sectionOrder":3,"sectionRank":0}"#) ?? false)
    groups[1].projectID = .init("/synthetic/" + String(repeating:"project",count:100))
    _ = try await NativeSessionPersistencePreparation.prepare(capture,product:changed(product,groups:groups),surfacePolicy:policy)
    let longID = "project-chat:" + String(repeating:"long-project/",count:100)
    var longGroup = Product.Group(nativeGroupID:99,id:.init(longID),name:"Long project",kind:.projectChat,
      pinned:false,managed:true,createdAt:2)
    longGroup.projectID = .init(longID)
    let longValue = try await NativeSessionPersistencePreparation.prepare(capture,
      product:changed(product,groups:[groups[0],longGroup]),surfacePolicy:policy)
    XCTAssertEqual(longValue.session.groups?.first?.id,.init("native-group-99"))
    XCTAssertTrue(longValue.session.groups?.first?.metadataJSON?.contains(longID) ?? false)
    groups[1].name = String(repeating:"x",count:4*1024*1024+1)
    do { _ = try await NativeSessionPersistencePreparation.prepare(capture,product:changed(product,groups:groups),surfacePolicy:policy); XCTFail() }
    catch { XCTAssertEqual(error as? NativeSessionPersistenceError,.limitExceeded) }
  }
}
