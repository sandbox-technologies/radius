import CElectronNativeBrowser
import Foundation
import CoreGraphics

public struct NativeBrowserPaneChrome: @unchecked Sendable, Equatable {
  public let titleImage: CGImage
  public let imageScale: Double
  public let headerHeight: Double
  public let cornerRadius: Double
  public var borderWidth: Double
  public let backgroundARGB: UInt32
  public var borderARGB: UInt32
  public var highlightARGB: UInt32
  public init(titleImage: CGImage, imageScale: Double, headerHeight: Double, cornerRadius: Double,
              borderWidth: Double, backgroundARGB: UInt32, borderARGB: UInt32, highlightARGB: UInt32 = 0) {
    self.titleImage = titleImage; self.imageScale = imageScale; self.headerHeight = headerHeight
    self.cornerRadius = cornerRadius; self.borderWidth = borderWidth; self.backgroundARGB = backgroundARGB
    self.borderARGB = borderARGB; self.highlightARGB = highlightARGB
  }
  public static func == (lhs: Self, rhs: Self) -> Bool {
    lhs.titleImage === rhs.titleImage && lhs.imageScale == rhs.imageScale &&
      lhs.headerHeight == rhs.headerHeight && lhs.cornerRadius == rhs.cornerRadius &&
      lhs.borderWidth == rhs.borderWidth && lhs.backgroundARGB == rhs.backgroundARGB &&
      lhs.borderARGB == rhs.borderARGB && lhs.highlightARGB == rhs.highlightARGB
  }
}

public struct NativeBrowserPaneFrame: Equatable, Sendable {
  public let tabID: Int32
  public let frame: CGRect
  public let chrome: NativeBrowserPaneChrome?
  public init(tabID: Int32, frame: CGRect, chrome: NativeBrowserPaneChrome? = nil) {
    self.tabID = tabID; self.frame = frame; self.chrome = chrome
  }
}

@MainActor private final class NativePaneDragLifetime {
  var active = false
  let cleanup: () -> Void
  init(_ cleanup: @escaping () -> Void) { self.cleanup = cleanup }
  func cancel() { guard active else { return }; active = false; cleanup() }
}

/// A scoped presentation lease; the browser owns both the retained surfaces and
/// committed layout. All calls remain on the browser/AppKit UI thread.
@MainActor
public final class NativeBrowserPaneDrag {
  public static let supportedPaneCounts = 1...16
  private let client: NativeBrowserClient
  private let id: UInt64
  private let lifetime: NativePaneDragLifetime
  private let paneIDs: [Int32]
  private var values: [ElectronNativeBrowserPaneFrameV1] = []
  private var presenting = false
  private var previewTargets: [NativeBrowserPaneFrame] = []
  private nonisolated let cancelOnRelease: @MainActor @Sendable () -> Void
  public private(set) var snapshot: NativeBrowserSnapshot
  public private(set) var active = true
  public private(set) var committed = false
  private var sidebarCommitted = false
  public var supportsSidebarDrop: Bool {
    (try? client.withPaneAPI { api, _ in
      api.capabilities & UInt64(ELECTRON_NATIVE_BROWSER_CAP_PANE_SIDEBAR) != 0
    }) ?? false
  }

  public init(client: NativeBrowserClient, frames: [NativeBrowserPaneFrame],
              expecting snapshot: NativeBrowserSnapshot) throws {
    self.client = client; self.snapshot = snapshot
    guard Self.supportedPaneCounts.contains(frames.count) else { throw NativeBrowserClientError.invalidABI }
    paneIDs = frames.map(\.tabID)
    guard Set(paneIDs).count == paneIDs.count, paneIDs.allSatisfy({ $0 > 0 }) else {
      throw NativeBrowserClientError.invalidABI
    }
    values.reserveCapacity(frames.count)
    let leaseID = try client.allocateViewportCommandID(expecting: snapshot, viewportOwner: client.viewportClientIdentity)
    id = leaseID
    let lifetime = NativePaneDragLifetime {
      _ = try? client.withPaneAPI { api, host in
        var command = ElectronNativeBrowserPaneDragV1(session_id: leaseID,
          expected_model_revision: 0, expected_layout_revision: 0, phase: 2, count: 0, frames: nil)
        return api.present_pane_drag!(host, &command)
      }
    }
    self.lifetime = lifetime
    cancelOnRelease = { lifetime.cancel() }
    try present(frames, phase: 0)
    lifetime.active = true
  }
  nonisolated deinit {
    let cleanup = cancelOnRelease
    if Thread.isMainThread { MainActor.assumeIsolated { cleanup() } }
    else { Task { @MainActor in cleanup() } }
  }

  @discardableResult private func present(_ frames: [NativeBrowserPaneFrame], phase: UInt32) throws -> Bool {
    // The C records borrow CGImages; keep their owners alive through the call.
    defer { withExtendedLifetime(frames) {} }
    guard active else { throw NativeBrowserClientError.closed }
    guard !presenting else { throw NativeBrowserClientError.invalidABI }
    if phase == 5 {
      let ids = frames.map(\.tabID)
      guard sidebarCommitted, !ids.isEmpty, Set(ids).count == ids.count,
        Set(ids).isSubset(of: Set(paneIDs)) else { throw NativeBrowserClientError.invalidABI }
    } else {
      guard frames.count == paneIDs.count else { throw NativeBrowserClientError.invalidABI }
      // Normal ordered updates need no Set allocation. Reordered batches remain
      // supported, but must contain exactly the acquired IDs.
      if !zip(frames, paneIDs).allSatisfy({ $0.0.tabID == $0.1 }) {
        guard Set(frames.map(\.tabID)) == Set(paneIDs) else { throw NativeBrowserClientError.invalidABI }
      }
    }
    for value in frames {
      let rect = value.frame
      guard rect.minX.isFinite, rect.minY.isFinite, rect.width.isFinite, rect.height.isFinite,
        rect.width >= 1, rect.height >= 1 else { throw NativeBrowserClientError.invalidABI }
    }
    presenting = true
    defer { presenting = false }
    values.removeAll(keepingCapacity: true)
    for value in frames {
      values.append(ElectronNativeBrowserPaneFrameV1(web_contents_id: value.tabID,
        x: value.frame.minX, y: value.frame.minY, width: value.frame.width, height: value.frame.height,
        title_image: value.chrome.map { UnsafeRawPointer(Unmanaged.passUnretained($0.titleImage).toOpaque()) },
        image_scale: value.chrome?.imageScale ?? 1, header_height: value.chrome?.headerHeight ?? 0,
        corner_radius: value.chrome?.cornerRadius ?? 0, border_width: value.chrome?.borderWidth ?? 0,
        background_argb: value.chrome?.backgroundARGB ?? 0, border_argb: value.chrome?.borderARGB ?? 0,
        highlight_argb: value.chrome?.highlightARGB ?? 0))
    }
    return try client.withPaneAPI { api, host in
      try values.withUnsafeBufferPointer { buffer in
        var command = ElectronNativeBrowserPaneDragV1(session_id: id,
          expected_model_revision: snapshot.modelRevision, expected_layout_revision: snapshot.layoutRevision,
          phase: phase, count: UInt32(buffer.count), frames: buffer.baseAddress)
        let status = api.present_pane_drag!(host, &command)
        if (phase == 3 || phase == 4 || phase == 5) && status == UInt32(ELECTRON_NATIVE_BROWSER_BUSY) { return false }
        guard status == UInt32(ELECTRON_NATIVE_BROWSER_OK) else { throw NativeBrowserFailure(status) }
        return true
      }
    }
  }
  public func update(_ frames: [NativeBrowserPaneFrame]) throws { try present(frames, phase: 1) }
  /// Discrete destination geometry only; never call with sampled motion frames.
  public func preparePreviews(_ frames: [NativeBrowserPaneFrame]) throws {
    guard active, !committed else { throw NativeBrowserClientError.invalidABI }
    guard frames != previewTargets else { return }
    try client.withPaneAPI { api, _ in
      guard api.capabilities & UInt64(ELECTRON_NATIVE_BROWSER_CAP_PANE_PREVIEWS) != 0 else {
        throw NativeBrowserClientError.missingCapability
      }
    }
    try present(frames, phase: 6)
    previewTargets = frames
  }
  public func suspendPreviews(_ frames: [NativeBrowserPaneFrame]) throws {
    guard !previewTargets.isEmpty else { return }
    try present(frames, phase: 7)
    previewTargets = []
  }
  public func isPrepared(_ frames: [NativeBrowserPaneFrame]) throws -> Bool { try present(frames, phase: 4) }
  public func finish(_ frames: [NativeBrowserPaneFrame]) throws -> Bool {
    guard committed else { throw NativeBrowserClientError.invalidABI }
    if try present(frames, phase: 3) { active = false; lifetime.active = false; return true }
    return false
  }
  /// Returning to the unchanged source is a visual handoff, not a model commit.
  /// Keep the lease through the same native presentation receipt as a drop.
  public func finishReturning(_ frames: [NativeBrowserPaneFrame]) throws -> Bool {
    guard !committed else { throw NativeBrowserClientError.invalidABI }
    if try present(frames, phase: 3) { active = false; lifetime.active = false; return true }
    return false
  }
  /// A create-and-split command can be owned by another adapter. Adopt only its
  /// observed, current receipt; retain the original lease until phase 3 confirms
  /// the acquired page has submitted a frame at its committed viewport size.
  public func adoptCommittedLayout(_ accepted: NativeBrowserSnapshot) throws {
    guard active, !committed else { throw NativeBrowserClientError.invalidABI }
    try client.validateSnapshotOwner(accepted)
    let live = try client.readSnapshot()
    guard accepted.windowSessionID == snapshot.windowSessionID,
      accepted.modelRevision > snapshot.modelRevision,
      accepted.layoutRevision > snapshot.layoutRevision,
      live.windowSessionID == accepted.windowSessionID,
      live.modelRevision == accepted.modelRevision,
      live.layoutRevision == accepted.layoutRevision else { throw NativeBrowserClientError.observationInvalidated }
    snapshot = accepted; committed = true
  }
  public func cancel() {
    guard active else { return }
    lifetime.cancel(); active = false
  }
  public func finishSidebar(_ frames: [NativeBrowserPaneFrame]) throws -> Bool {
    guard committed, sidebarCommitted else { throw NativeBrowserClientError.invalidABI }
    if try present(frames, phase: 5) { active = false; lifetime.active = false; return true }
    return false
  }
  public func commit(source: Int32, target: Int32, zone: UInt32) throws -> NativeBrowserCommandOutcome {
    guard active, !committed, source > 0, target > 0, source != target,
      zone <= 6, zone <= 4 || supportsSidebarDrop else {
      throw NativeBrowserClientError.invalidABI
    }
    let result = try client.movePane(source: source, target: target, zone: zone, expecting: snapshot)
    guard let accepted = result.snapshot else { throw NativeBrowserFailure(result.status) }
    snapshot = accepted; committed = true
    sidebarCommitted = zone >= 5
    return result
  }
}

extension NativeBrowserClient {
  /// Same atomic browser transaction for pane and sidebar sources. No preview
  /// tree or speculative order is installed as committed browser state.
  public func movePane(source: Int32, target: Int32, zone: UInt32,
                       expecting snapshot: NativeBrowserSnapshot) throws -> NativeBrowserCommandOutcome {
    guard source > 0, target > 0, source != target, zone <= 6 else { throw NativeBrowserClientError.invalidABI }
    let commandID = try allocateViewportCommandID(expecting: snapshot, viewportOwner: viewportClientIdentity)
    let result = try withPaneAPI { api, host in
      var command = ElectronNativeBrowserMovePaneV1(command_id: commandID,
        expected_model_revision: snapshot.modelRevision, expected_layout_revision: snapshot.layoutRevision,
        source_id: source, target_id: target, zone: zone, reserved: 0)
      var result = ElectronNativeBrowserCommandResultV1()
      let status = api.move_pane!(host, &command, &result)
      guard status == result.status else { throw NativeBrowserClientError.invalidABI }
      return viewportCommandOutcome(result)
    }
    guard result.succeeded else { throw NativeBrowserFailure(result.status) }
    return result
  }
}
