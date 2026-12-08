import Foundation
import XCTest

@testable import RadiusNativeTabs

final class RadiusNativeSidebarPreferencesTests: XCTestCase {
  private var suiteName: String!
  private var defaults: UserDefaults!

  override func setUp() {
    super.setUp()
    suiteName = "RadiusNativeSidebarPreferencesTests.\(UUID().uuidString)"
    defaults = UserDefaults(suiteName: suiteName)
    defaults.removePersistentDomain(forName: suiteName)
  }

  override func tearDown() {
    defaults.removePersistentDomain(forName: suiteName)
    defaults = nil
    suiteName = nil
    super.tearDown()
  }

  func testConfiguredSuiteIsIsolatedAndRetainedAcrossStoreLifetimes() throws {
    let isolated = "\(suiteName!).isolated"
    let isolatedDefaults = try XCTUnwrap(UserDefaults(suiteName: isolated))
    defer { isolatedDefaults.removePersistentDomain(forName: isolated) }
    let environment = ["RADIUS_NATIVE_SIDEBAR_PREFERENCE_SUITE": isolated]
    let stored = RadiusNativeSidebarPresentationState(sidebarCollapsed: true, sidebarWidth: 312)
    RadiusNativeSidebarPreferenceStore.configured(environment: environment, fallback: defaults).save(stored)
    XCTAssertEqual(
      RadiusNativeSidebarPreferenceStore.configured(environment: environment, fallback: defaults)
        .load(seed: .init(sidebarWidth: 220), minimumWidth: 180, maximumWidth: 360), stored)
    let unchanged = RadiusNativeSidebarPreferenceStore.configured(environment: [:], fallback: defaults)
      .load(seed: .init(sidebarWidth: 220), minimumWidth: 180, maximumWidth: 360)
    XCTAssertFalse(unchanged.sidebarCollapsed)
    XCTAssertEqual(unchanged.sidebarWidth, 220)
    XCTAssertEqual(defaults.integer(forKey: "radius.native-sidebar.presentation.version"), 2)
    XCTAssertEqual(defaults.double(forKey: "radius.native-sidebar.presentation.width"), 220)
  }

  func testFirstLoadMigratesLegacyRendererPresentationSeeds() {
    let store = RadiusNativeSidebarPreferenceStore(defaults: defaults)
    let seed = RadiusNativeSidebarPresentationState(
      sidebarCollapsed: true,
      sidebarWidth: 248,
      collapsedSectionIDs: [
        RadiusNativeSidebarPresentationState.projectsSectionID,
        "project:radius",
      ]
    )

    // Per-project collapse is dropped: sections have no header row to expand from.
    let migrated = RadiusNativeSidebarPresentationState(
      sidebarCollapsed: true,
      sidebarWidth: 248,
      collapsedSectionIDs: [RadiusNativeSidebarPresentationState.projectsSectionID]
    )
    XCTAssertEqual(
      store.load(seed: seed, minimumWidth: 212, maximumWidth: 360),
      migrated
    )

    let replacementSeed = RadiusNativeSidebarPresentationState(
      sidebarCollapsed: false,
      sidebarWidth: 220
    )
    XCTAssertEqual(
      store.load(seed: replacementSeed, minimumWidth: 212, maximumWidth: 360),
      migrated
    )
  }

  func testNativeChangesRemainAuthoritativeAfterRendererUpdates() {
    let store = RadiusNativeSidebarPreferenceStore(defaults: defaults)
    var native = store.load(
      seed: .init(sidebarWidth: 220),
      minimumWidth: 180,
      maximumWidth: 360
    )
    native.sidebarWidth = 314
    native.sidebarCollapsed = true
    native.toggleSection("project:inspector")
    native.toggleSection(RadiusNativeSidebarPresentationState.projectsSectionID)
    store.save(native)

    let reloaded = store.load(
      seed: .init(sidebarWidth: 190, collapsedSectionIDs: ["project:renderer"]),
      minimumWidth: 212,
      maximumWidth: 360
    )

    XCTAssertEqual(reloaded.sidebarWidth, 314)
    XCTAssertTrue(reloaded.sidebarCollapsed)
    XCTAssertEqual(
      reloaded.collapsedSectionIDs,
      [RadiusNativeSidebarPresentationState.projectsSectionID]
    )
  }

  func testPresentationStateOverridesOnlyNativeSidebarPresentation() {
    let state = RadiusNativeBrowserShellState(
      shellId: "preferences",
      activeTabId: 1,
      sidebarWidth: 220,
      projectsCollapsed: false,
      tabs: [RadiusNativeTab(tabId: 1, title: "One", active: true)],
      tabGroups: [RadiusNativeTabGroup(id: "group", name: "Group", tabIds: [1])],
      tabSections: [
        RadiusNativeTabSection(
          id: "project:radius",
          title: "Radius",
          groupIds: ["group"],
          collapsed: false
        )
      ]
    )
    let presentation = RadiusNativeSidebarPresentationState(
      sidebarCollapsed: true,
      sidebarWidth: 300,
      collapsedSectionIDs: [
        RadiusNativeSidebarPresentationState.projectsSectionID,
        "project:radius",
      ]
    )

    let resolved = presentation.applying(to: state)

    XCTAssertEqual(resolved.sidebarWidth, 300)
    XCTAssertTrue(resolved.sidebarCollapsed)
    XCTAssertTrue(resolved.projectsCollapsed)
    XCTAssertFalse(resolved.tabSections[0].collapsed)
    XCTAssertEqual(resolved.tabs, state.tabs)
    XCTAssertEqual(resolved.tabGroups, state.tabGroups)
    XCTAssertEqual(resolved.splitLayout, state.splitLayout)
    XCTAssertEqual(resolved.revision, state.revision)
  }

  func testStoredWidthIsClampedToCurrentNativeBounds() {
    let store = RadiusNativeSidebarPreferenceStore(defaults: defaults)
    store.save(.init(sidebarWidth: 900, collapsedSectionIDs: ["", "project:one"]))

    let state = store.load(
      seed: .init(sidebarWidth: 220),
      minimumWidth: 212,
      maximumWidth: 360
    )

    XCTAssertEqual(state.sidebarWidth, 360)
    XCTAssertEqual(state.collapsedSectionIDs, [])
  }

  func testLayoutReservationRelayPublishesOnlyNativeWidthChanges() {
    var relay = RadiusNativeSidebarLayoutReservationRelay(initialWidth: 220)

    XCTAssertNil(relay.nextWidth(220.2))
    XCTAssertEqual(relay.nextWidth(248), 248)
    XCTAssertNil(relay.nextWidth(248.2))
    XCTAssertEqual(relay.nextWidth(314), 314)
    XCTAssertNil(relay.nextWidth(314.4))
    XCTAssertEqual(relay.nextWidth(248), 248)
  }
}
