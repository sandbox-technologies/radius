import AppKit
import CRadiusPanePreview
import QuartzCore
import RadiusPaneKit
import RadiusBrowserBridge

/// Browser-only adapter. It never reparents a guest or installs a preview tree.
/// Native surface references and the model transaction are owned by Electron.
@MainActor
final class RadiusNativePaneDragPresenter: NSObject {
  static let supportedPaneCounts = NativeBrowserPaneDrag.supportedPaneCounts
  struct Configuration {
    let projection: RadiusNativePaneKitAdapter.Projection
    let bounds: CGRect
    let panes: [String: CGRect]
    let viewports: [String: CGRect]
    let titles: [String: String]
    let dark: Bool
    let accentColor: NSColor
    var sourceTab: RadiusNativeTab? = nil
  }
  /// Instance-scoped transport seam. Tests supply the existing C-ABI double,
  /// while the presenter and its real client/surface lease keep all decisions.
  struct BrowserAccess {
    var enabled: @MainActor () -> Bool = { RadiusNativePaneDragPresenter.enabled }
    var open: @MainActor (NSView) throws -> NativeBrowserClient = {
      try NativeBrowserClient(nativeContentView: Unmanaged.passUnretained($0).toOpaque())
    }
  }
  private let now: () -> TimeInterval
  private let reducedMotion: () -> Bool
  private let browser: BrowserAccess
  private weak var root: NSView?
  private weak var source: NSView?
  private weak var modelSource: NSView?
  private weak var trace: RadiusNativePerformanceTrace?
  private var configuration: Configuration?
  private var frozen: Configuration?
  private var drag = PaneDragSession()
  private var client: NativeBrowserClient?
  private var surfaces: NativeBrowserPaneDrag?
  private var motion = PaneMotion()
  private let chrome = RadiusNativePaneDragChrome()
  private let singletonPreview = RadiusNativeSingletonSplitPreview(frame: .zero)
  private var sidebarSingletonSurface: RadiusNativeSingletonSurface?
  var canSplitSingleton: ((Int) -> Bool)?
  var onSplitSingleton: ((RadiusNativeSingletonSplit) -> Void)?
  private var previewOperation: String?
  var onPreviewRequest: ((String, Int) -> Void)?
  var sidebarGeometry: ((CGPoint, Bool) -> RadiusNativePaneSidebarGeometry?)?
  var onSidebarPreview: ((RadiusNativePaneSidebarDrop?, CGPoint, Int) -> Void)?
  var onSidebarCommit: (() -> Void)?
  var onTearOut: ((RadiusNativeTabTearOutPhase, RadiusNativeDragSession, Int, CGPoint, CGRect) -> Void)?
  private var tearOutStarted = false
  var captureHeader: ((String, Int, CGRect, CGFloat) -> CGImage?)?
  var headerBackground: ((String, Int) -> NSColor?)?
  var captureHeaderActions: ((String, Int) -> RadiusNativePaneDragActions?)?
  private var headerActions: [String: RadiusNativePaneDragActions] = [:]
  var captureCardPaint: ((String, Int) -> RadiusNativeBrowserCardPaint?)?
  private var dragShadows: RadiusNativePaneDragShadows?
  private var shadowFrames: [String: CGRect] = [:]
  private let dragCoordinator: RadiusNativeDragCoordinator
  private var interaction = RadiusNativeDragSession()
  var onPlacementHaptic: (() -> Void)?
  private var visibleFrames: [NativeBrowserPaneFrame] = []
  private var visibleLayoutRevision: UInt64 = 0
  private var stopLink: (() -> Void)?
  private var monitor: Any?
  private var observers: [NSObjectProtocol] = []
  private var readiness: Timer?
  private var preparation: Timer?
  private var preparationDeadline: TimeInterval = 0
  private var handoffDeadline = RadiusNativePaneHandoffDeadline()
  private var lastTarget: PaneDropTarget?
  private var sidebarContentFrames: [String: CGRect]?
  private var finalFrames: [String: CGRect]?
  private var lastFrames: [NativeBrowserPaneFrame] = []
  private var frameBuffer: [NativeBrowserPaneFrame] = []
  private var frameSlots: [RadiusNativePaneFrameSlot] = []
  private var thumbnailStarted: UInt64?
  private var preparationStarted: UInt64?
  private var nativeChrome: [String: NativeBrowserPaneChrome] = [:]
  private var singletonChrome: [String: NativeBrowserPaneChrome] = [:]
  private var accentARGB: UInt32 = 0
  private var highlightARGB: UInt32 = 0
  private var click: (() -> Void)?
  var onPresentation: ((Bool) -> Void)?
  var canFinishPresentation: (() -> Bool)?
  var onPreparePresentationHandoff: (() -> Void)?
  var onFailure: ((String) -> Void)?
  private(set) var tickCount = 0
  private(set) var committedCount = 0
  private(set) var targetResolutionCount = 0
  var active: Bool { frozen != nil }
  var presenting: Bool { (active && interaction.presenting) || sidebarSingletonSurface?.presenting == true }
  var animating: Bool { stopLink != nil }
  var debugHeaderColors: [String: UInt32] { nativeChrome.mapValues(\.backgroundARGB) }
  static var enabled: Bool {
    if #available(macOS 14, *) {
      return ProcessInfo.processInfo.environment["RADIUS_PANE_DRAG"] != "0" && NativeBrowserClient.supportsPaneDrag
    }
    return false
  }
  init(root: NSView, source: NSView, modelSource: NSView? = nil, trace: RadiusNativePerformanceTrace? = nil,
       dragCoordinator: RadiusNativeDragCoordinator = RadiusNativeDragCoordinator(),
       now: @escaping () -> TimeInterval = CACurrentMediaTime,
       reducedMotion: (() -> Bool)? = nil, browser: BrowserAccess? = nil) {
    self.root = root; self.source = source; self.trace = trace
    self.modelSource = modelSource ?? source
    self.dragCoordinator = dragCoordinator
    self.now = now; self.browser = browser ?? BrowserAccess()
    self.reducedMotion = reducedMotion ?? { NSWorkspace.shared.accessibilityDisplayShouldReduceMotion }
    chrome.compositorOwnsPanes = true
    super.init()
    chrome.onMiniatureVisibilityChanged = { [weak self] visible in
      guard let self else { return }
      self.trace?.recordCommand(.paneDragMiniatureVisibility,
        commandId: self.previewOperation ?? "", action: visible ? "show" : "hide",
        nativeRevision: nil, nativeLayoutRevision: nil)
    }
  }
  deinit {
    MainActor.assumeIsolated {
      stopLink?(); readiness?.invalidate(); preparation?.invalidate()
      if let monitor { NSEvent.removeMonitor(monitor) }
      for observer in observers { NotificationCenter.default.removeObserver(observer); NSWorkspace.shared.notificationCenter.removeObserver(observer) }
      surfaces?.cancel()
      try? client?.close()
      dragCoordinator.finish(interaction)
    }
  }
  func configure(_ next: Configuration?, visibleFrames: [NativeBrowserPaneFrame] = [],
                 layoutRevision: UInt64 = 0) {
    configuration = next
    self.visibleFrames = visibleFrames
    visibleLayoutRevision = layoutRevision
    if let sidebar = sidebarSingletonSurface, sidebar.committing {
      sidebar.configureCommitted(next)
    } else if let sidebar = sidebarSingletonSurface,
      next?.projection.snapshot != sidebar.configuration.projection.snapshot || next?.bounds != sidebar.configuration.bounds {
      showSidebarSingleton(nil)
    }
    if interaction.committing || interaction.awaitingSidebar { return }
    guard let frozen else { return }
    guard let next, next.bounds == frozen.bounds,
      next.projection.snapshot.layoutID == frozen.projection.snapshot.layoutID,
      next.projection.tabIDsByPaneID == frozen.projection.tabIDsByPaneID else { cancel(); return }
    if let surfaces, surfaces.committed {
      guard next.projection.snapshot.revision >= surfaces.snapshot.layoutRevision else { return }
      guard next.projection.snapshot.revision == surfaces.snapshot.layoutRevision else { cancel(); return }
      finalFrames = next.viewports
      retarget(next.panes)
      startReadiness()
    } else if next.projection.snapshot != frozen.projection.snapshot {
      cancel()
    }
  }
  func beginSidebarSingletonCommit(_ split: RadiusNativeSingletonSplit) throws {
    guard let sidebar = sidebarSingletonSurface else { return }
    // A release before acquisition has no visible preview to retain.
    guard sidebar.presenting else { showSidebarSingleton(nil, force: true); return }
    try sidebar.beginCommit(split)
  }
  func showSidebarSingleton(_ split: RadiusNativeSingletonSplit?, force: Bool = false) {
    guard let split else {
      guard force || sidebarSingletonSurface?.committing != true else { return }
      let previous = sidebarSingletonSurface; sidebarSingletonSurface = nil
      previous?.cancel(); return
    }
    guard !active, let config = configuration, let root, let modelSource,
      config.projection.snapshot.revision == split.layoutRevision,
      config.projection.snapshot.root.paneIDs.count == 1,
      let id = config.projection.snapshot.root.paneIDs.first else { return }
    do {
      if sidebarSingletonSurface == nil {
        let scale = root.window?.backingScaleFactor ?? 2
        guard let pane = config.panes[id], let viewport = config.viewports[id] else { return }
        let header = captureHeader?(id, split.source,
          .init(x: pane.minX, y: pane.minY, width: pane.width, height: viewport.minY - pane.minY), scale)
        let surface = try RadiusNativeSingletonSurface(configuration: config, drop: split,
          root: root, source: modelSource, header: header, scale: scale)
        sidebarSingletonSurface = surface
        surface.onPresentation = { [weak self] active in self?.onPresentation?(active) }
        surface.onFinished = { [weak self] in self?.showSidebarSingleton(nil, force: true) }
        surface.canFinishPresentation = { [weak self] in self?.canFinishPresentation?() == true }
        surface.onPreparePresentationHandoff = { [weak self] in self?.onPreparePresentationHandoff?() }
      }
      sidebarSingletonSurface?.update(split)
    } catch { showSidebarSingleton(nil) }
  }
  @discardableResult func press(cellID: String, event: NSEvent, click: @escaping () -> Void) -> Bool {
    guard !active, browser.enabled(), let root, let source, root.window === event.window,
      !root.isHiddenOrHasHiddenAncestor, let configuration,
      Self.supportedPaneCounts.contains(configuration.panes.count) else { return false }
    do {
      try drag.begin(sourceID: cellID, at: root.convert(event.locationInWindow, from: nil),
        snapshot: configuration.projection.snapshot,
        geometry: PaneGeometry(frames: configuration.panes, order: configuration.projection.snapshot.root.paneIDs))
    } catch { return false }
    guard let tabID = configuration.projection.tabIDsByPaneID[cellID],
      let session = dragCoordinator.begin(source: .pane, tabIDs: [tabID]) else { drag.cancel(); return false }
    interaction = session
    self.frozen = configuration; self.click = click
    previewOperation = session.id
    chrome.dark = configuration.dark; chrome.titles = configuration.titles
    chrome.accentColor = configuration.accentColor
    chrome.frames = configuration.panes; chrome.headerInsets = headerInsets(configuration)
    chrome.frame = root.bounds
    chrome.sourceTitle = configuration.titles[cellID] ?? "Pane"
    monitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDragged, .leftMouseUp, .keyDown]) { [weak self] event in
      guard let self else { return event }
      if event.type == .keyDown {
        if event.keyCode == 53 { self.cancelGesture(); return nil }
        return event
      }
      guard event.window === source.window else { self.cancel(); return event }
      if event.type == .leftMouseDragged { self.move(to: root.convert(event.locationInWindow, from: nil)) }
      else { self.release(at: root.convert(event.locationInWindow, from: nil)) }
      return nil
    }
    for name in [NSWindow.didResignKeyNotification, NSWindow.willMiniaturizeNotification, NSWindow.willCloseNotification] {
      observers.append(NotificationCenter.default.addObserver(forName: name, object: root.window, queue: .main) { [weak self] _ in
        MainActor.assumeIsolated { self?.cancel() }
      })
    }
    observers.append(NSWorkspace.shared.notificationCenter.addObserver(
      forName: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, object: nil, queue: .main) { [weak self] _ in
        MainActor.assumeIsolated {
          guard let self, self.presenting, self.reducedMotion() else { return }
          self.motion.retarget(to: self.motion.targetFrames, at: self.now(), reducedMotion: true)
          self.render()
        }
      })
    return true
  }
  private func headerInsets(_ config: Configuration) -> [String: CGFloat] {
    config.panes.mapValues { _ in CGFloat(36) }.merging(
      Dictionary(uniqueKeysWithValues: config.viewports.compactMap { id, viewport in
        config.panes[id].map { (id, viewport.minY - $0.minY) }
      }), uniquingKeysWith: { _, rhs in rhs })
  }
  private func beginSurfaces() throws {
    guard surfaces == nil, let modelSource, let root, let frozen else { return }
    interaction.prepare()
    if frozen.panes.count == 1 {
      // There is no residual split to project. Keep the sole page in place
      // while its pointer artifact moves between sidebar and window targets.
      sidebarContentFrames = frozen.panes
    } else if let sourceID = drag.sourceID {
      sidebarContentFrames = try Self.previewFrames(
        PanePreview.extracting(sourceID, from: frozen.projection.snapshot), in: frozen.bounds)
    }
    let started = trace?.beginSpan()
    preparationStarted = started
    defer { trace?.finishSpan(.paneDragPrepare, startedAt: started, nativeRevision: Int(clamping: surfaces?.snapshot.modelRevision ?? 0)) }
    frameSlots = try frozen.projection.snapshot.root.paneIDs.map { id in
      guard let tab = frozen.projection.tabIDsByPaneID[id], let tabID = Int32(exactly: tab),
        let pane = frozen.panes[id], let viewport = frozen.viewports[id] else { throw PaneLayoutError.invalidGeometry }
      return RadiusNativePaneFrameSlot(id: id, tabID: tabID, pane: pane, viewport: viewport)
    }
    frameBuffer.reserveCapacity(frameSlots.count)
    lastFrames.reserveCapacity(frameSlots.count)
    chrome.prepareMiniature(sourceWindowSize: root.window?.contentLayoutRect.size ?? root.bounds.size)
    if let operation = previewOperation, let id = drag.sourceID,
      let tabID = frozen.projection.tabIDsByPaneID[id] {
      thumbnailStarted = trace?.beginSpan()
      onPreviewRequest?(operation, tabID)
    }
    let scale = root.window?.backingScaleFactor ?? 2
    accentARGB = RadiusNativePaneDragChrome.argb(chrome.accentColor)
    highlightARGB = RadiusNativePaneDragChrome.argb(chrome.highlightColor)
    for (id, height) in headerInsets(frozen) {
      guard let pane = frozen.panes[id], let tabID = frozen.projection.tabIDsByPaneID[id],
        let image = captureHeader?(id, tabID,
          CGRect(x: pane.minX, y: pane.minY, width: pane.width, height: height), scale)
        else { throw PaneLayoutError.invalidMove }
      nativeChrome[id] = .init(titleImage: image, imageScale: scale, headerHeight: height,
        cornerRadius: RadiusNativePageCorners.radius, borderWidth: 0,
        backgroundARGB: RadiusNativePaneDragChrome.argb(headerBackground?(id, tabID) ??
          (frozen.dark ? NSColor(srgbRed: 0.13, green: 0.13, blue: 0.14, alpha: 1) : .windowBackgroundColor)),
        borderARGB: 0)
      if let base = nativeChrome[id] { singletonChrome[id] = try Self.headerlessChrome(base) }
      if height > 0, let actions = captureHeaderActions?(id, tabID) {
        actions.identifier = .init("radius.pane-drag-actions.\(id)")
        headerActions[id] = actions
      }
    }
    let paints = Dictionary(uniqueKeysWithValues: frameSlots.compactMap { slot in
      captureCardPaint?(slot.id, Int(slot.tabID)).map { (slot.id, $0) }
    })
    dragShadows = RadiusNativePaneDragShadows(styles: paints, outer: frozen.bounds, bounds: root.bounds)
    let client = try browser.open(modelSource)
    let snapshot = try client.readSnapshot()
    guard snapshot.layoutRevision == frozen.projection.snapshot.revision else {
      try client.close(); throw PaneLayoutError.staleRevision
    }
    self.client = client
    surfaces = try NativeBrowserPaneDrag(client: client,
      frames: nativeFrames(frozen.viewports), expecting: snapshot)
    client.onObservation = { [weak self] result in
      guard let self, !self.interaction.committing, let surfaces = self.surfaces else { return }
      guard case .success(let observed) = result,
        observed.modelRevision == surfaces.snapshot.modelRevision,
        observed.layoutRevision == surfaces.snapshot.layoutRevision else { self.cancel(); return }
      if self.interaction.awaitingSidebar { return }
      // Title/loading invalidations can include a same-tab navigation without
      // changing layout/model revisions. Revalidate the engine's document
      // tokens using the cached visible batch, even while the pointer is still.
      if !self.lastFrames.isEmpty {
        do { try surfaces.update(self.lastFrames) } catch { self.cancel() }
      }
    }
  }
  private func activatePresentationIfPrepared() throws -> Bool {
    if presenting { return true }
    guard let surfaces, let root, let frozen else { return false }
    guard try surfaces.isPrepared(nativeFrames(frozen.viewports)) else {
      if preparation == nil {
        preparationDeadline = now() + 2
        let timer = Timer(timeInterval: 1.0 / 120, repeats: true) { [weak self] _ in
          MainActor.assumeIsolated {
            guard let self else { return }
            if self.now() >= self.preparationDeadline { self.cancel(); return }
            let release = self.interaction.pendingRelease
            if let point = self.drag.location { self.move(to: point) }
            if self.presenting, let point = release {
              self.release(at: point)
            }
          }
        }
        preparation = timer; RunLoop.main.add(timer, forMode: .common)
      }
      return false
    }
    preparation?.invalidate(); preparation = nil
    trace?.finishSpan(.paneDragReady, startedAt: preparationStarted,
      nativeRevision: Int(clamping: surfaces.snapshot.modelRevision))
    preparationStarted = nil
    guard interaction.prepared() else { return false }
    motion.retarget(to: frozen.panes, at: now(), reducedMotion: true)
    root.addSubview(chrome, positioned: .above, relativeTo: nil)
    chrome.layer?.zPosition = 10000
    onPresentation?(true)
    dragShadows?.present(frozen.panes, in: root)
    for (id, actions) in headerActions {
      if let pane = frozen.panes[id] { actions.present(pane: pane, in: root) }
    }
    return true
  }
  func move(to point: CGPoint) {
    guard interaction.acceptsPointer, let frozen, surfaces?.committed != true else { return }
    let target = drag.update(to: point)
    guard drag.phase == .dragging else { return }
    do {
      try beginSurfaces()
      guard try activatePresentationIfPrepared() else { return }
    } catch { fail(error); return }
    let previous = interaction.destination
    defer {
      if case .newTabSplit = interaction.destination {} else {
        singletonPreview.show(nil, in: root ?? chrome, dark: frozen.dark, accent: frozen.accentColor)
      }
    }
    let sourceID = drag.sourceID.flatMap { frozen.projection.tabIDsByPaneID[$0] }
    if let root, let container = root.window?.contentView,
      Self.isOutsideWindow(point, bounds: root.convert(container.bounds, from: container),
        previouslyOutside: previous == .outsideWindow), onTearOut != nil {
      if previous.isSidebar { onSidebarPreview?(nil, point, 0) }
      acceptDestination(.outsideWindow, point: point)
      lastTarget = nil; chrome.dropPaneID = nil
      if previous != .outsideWindow, let sidebarContentFrames { retarget(sidebarContentFrames) }
      publishTearOut(at: point)
      return
    }
    defer { if tearOutStarted { publishTearOut(at: point) } }
    let nextSidebar = surfaces?.supportsSidebarDrop == true ? sourceID.flatMap { id in
      sidebarGeometry?(point, previous.isSidebar)?.destination(at: point, sourceTabID: id, previous: previous)
    } : nil
    if let nextSidebar {
      let entering = !previous.isSidebar
      acceptDestination(nextSidebar, point: point)
      lastTarget = nil; chrome.dropPaneID = nil
      if entering, let sidebarContentFrames { retarget(sidebarContentFrames) }
      if let id = sourceID {
        onSidebarPreview?(nextSidebar.sidebarPreview, point, id)
      }
      return
    }
    if previous.isSidebar || previous == .outsideWindow {
      onSidebarPreview?(nil, point, 0); lastTarget = nil
      // Restore chrome ownership before rendering the first re-entry frame.
      acceptDestination(.content(nil), point: point)
      retarget(frozen.panes)
    }
    if frozen.panes.count == 1, let sourceID, canSplitSingleton?(sourceID) == true, let root {
      let previousSplit: RadiusNativeSingletonSplit?
      if case .newTabSplit(let split) = previous { previousSplit = split } else { previousSplit = nil }
      if let split = RadiusNativeSingletonSplit.resolve(source: sourceID, projection: frozen.projection,
        bounds: frozen.bounds, point: point, previous: previousSplit) {
        acceptDestination(.newTabSplit(split), point: point)
        singletonPreview.show(split, in: root, dark: frozen.dark, accent: frozen.accentColor)
        if previous != interaction.destination, let id = drag.sourceID {
          retarget([id: split.sourceFrame])
        }
        return
      }
      acceptDestination(.content(nil), point: point)
      if case .newTabSplit = previous { retarget(frozen.panes) }
      return
    }
    if target != lastTarget {
      lastTarget = target; targetResolutionCount += 1
      do {
        let preview = try drag.intent.map { try PanePreview.project($0, in: frozen.projection.snapshot) }
        let frames = try preview.map { try Self.previewFrames($0, in: frozen.bounds) } ?? frozen.panes
        acceptDestination(.content(drag.intent), point: point)
        // Hit zones use press-time geometry, but paint must follow the actual
        // projected source pane (removing it may collapse/grow the target).
        chrome.dropPaneID = interaction.destination.intent?.sourceID
        retarget(frames)
      } catch {
        // An undersized edge target is not actionable; return to the accepted
        // layout without changing the browser or offering a misleading drop.
        acceptDestination(.content(nil), point: point)
        chrome.dropPaneID = nil; retarget(frozen.panes)
      }
    } else {
      acceptDestination(.content(previous.isSidebar || previous == .outsideWindow ? nil : previous.intent), point: point)
    }
  }
  static func isOutsideWindow(_ point: CGPoint, bounds: CGRect, previouslyOutside: Bool) -> Bool {
    // Spatial hysteresis only; crossing the window never waits for a timer.
    !bounds.insetBy(dx: previouslyOutside ? 4 : -4, dy: previouslyOutside ? 4 : -4).contains(point)
  }
  private func publishTearOut(at point: CGPoint) {
    guard let frozen, let pane = drag.sourceID, let frame = frozen.panes[pane],
      let tabID = frozen.projection.tabIDsByPaneID[pane] else { return }
    let phase: RadiusNativeTabTearOutPhase = tearOutStarted ? .update : .begin
    tearOutStarted = true
    onTearOut?(phase, interaction, tabID, point,
      CGRect(x: frame.minX, y: frame.minY, width: frame.width, height: 36))
  }
  private func finishTearOut(_ phase: RadiusNativeTabTearOutPhase) {
    guard tearOutStarted, let frozen, let pane = drag.sourceID, let frame = frozen.panes[pane],
      let tabID = frozen.projection.tabIDsByPaneID[pane] else { return }
    tearOutStarted = false
    onTearOut?(phase, interaction, tabID, drag.location ?? frame.origin,
      CGRect(x: frame.minX, y: frame.minY, width: frame.width, height: 36))
  }
  func refreshDragArtifact() {
    chrome.pointer = interaction.artifact == .paneMiniature ? drag.location : nil
  }
  private func acceptDestination(_ next: RadiusNativeDragSession.Destination, point: CGPoint) {
    let previous = interaction.destination
    let haptic = interaction.accept(next)
    // Choose one artifact before touching views; never unhide the miniature
    // transiently while the pointer still belongs to the sidebar.
    chrome.pointer = interaction.artifact == .paneMiniature ? point : nil
    if previous.isSidebar != next.isSidebar {
      trace?.recordCommand(.paneDragDestination, commandId: previewOperation ?? "",
        action: next.isSidebar ? "sidebar" : "content", nativeRevision: nil, nativeLayoutRevision: nil)
    }
    if haptic {
      trace?.recordCommand(.paneDragHaptic, commandId: previewOperation ?? "",
        action: next.isSidebar ? "sidebar-placement" : "pane-placement", nativeRevision: nil, nativeLayoutRevision: nil)
      onPlacementHaptic?()
    }
  }
  @discardableResult func moveAccessibly(sourceID: String, targetID: String, zone: PaneDropZone) -> Bool {
    guard let root, let window = root.window, let config = configuration,
      let source = config.panes[sourceID], let target = config.panes[targetID],
      let event = NSEvent.mouseEvent(with: .leftMouseDown,
        location: root.convert(CGPoint(x: source.midX, y: source.minY + 10), to: nil),
        modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
        context: nil, eventNumber: 0, clickCount: 1, pressure: 1),
      press(cellID: sourceID, event: event, click: {}) else { return false }
    var point = CGPoint(x: target.midX, y: target.midY)
    switch zone {
    case .center: break
    case .left: point.x = target.minX + target.width * 0.1
    case .right: point.x = target.maxX - target.width * 0.1
    case .top: point.y = target.minY + target.height * 0.1
    case .bottom: point.y = target.maxY - target.height * 0.1
    }
    move(to: point); release(at: point)
    return surfaces?.committed == true || interaction.pendingRelease != nil
  }
  /// Match native committed insets, including the unchanged sidebar-facing gap.
  static func previewFrames(_ snapshot: PaneSnapshot, in bounds: CGRect) throws -> [String: CGRect] {
    let frames = try PaneGeometry.resolve(snapshot, in: bounds,
      gap: RadiusNativeSplitPaneGeometryEngine.resizeLaneLength, minimumSize: .zero).frames
    // Reject, do not clamp: the preview must match the engine's exact ratios.
    guard frames.values.allSatisfy({ $0.width >= 86 && $0.height >= 96 }) else { throw PaneLayoutError.insufficientSpace }
    if case .pane = snapshot.root { return frames }
    return frames.mapValues {
        RadiusNativeSplitPaneGeometryEngine.paneFrame($0, outerBounds: bounds)
      }
  }
  func release(at point: CGPoint) {
    guard interaction.acceptsPointer, let frozen else { return }
    if drag.phase == .dragging { move(to: point) }
    guard active else { return }
    removeMonitor()
    if surfaces != nil && !presenting {
      interaction.queueRelease(point)
      return
    }
    if interaction.destination == .outsideWindow {
      guard interaction.beginCommit(.window) else { cancelGesture(); return }
      finishTearOut(.commit)
      // Native cross-window transfer owns the mutation. Release the retained
      // pane surfaces before adoption; do not extract/reorder the model first.
      cancel(preservingTearOut: true)
      return
    }
    finishTearOut(.cancel)
    if case .newTabSplit(let split) = interaction.destination {
      guard configuration?.projection.snapshot == frozen.projection.snapshot,
        canSplitSingleton?(split.source) == true, interaction.beginCommit(.panes) else { cancelGesture(); return }
      // Release the old one-surface lease before the native create-and-split
      // transaction adds its second page. The placeholder is never a tab ID.
      let commit = onSplitSingleton
      cancel()
      commit?(split)
      return
    }
    if let drop = interaction.destination.sidebarDrop, let surfaces, let paneID = drag.sourceID,
      let source = frozen.projection.tabIDsByPaneID[paneID],
      let sourceID = Int32(exactly: source), let targetID = Int32(exactly: drop.targetTabID) {
      // Keep the old complete presentation until the remaining native
      // viewports have submitted matching frames, including a single survivor.
      guard interaction.beginCommit(.sidebar) else { cancel(); return }
      stopLink?(); stopLink = nil
      // A release can arrive before the 80ms expansion finishes. Complete the
      // accepted preview rather than freezing partially expanded panes while
      // waiting for the native final-page receipt.
      motion.settle(); render()
      guard active else { return }
      chrome.pointer = nil; chrome.dropPaneID = nil
      onSidebarCommit?()
      do {
        _ = try surfaces.commit(source: sourceID, target: targetID, zone: drop.after ? 6 : 5)
        committedCount += 1
        interaction.committed()
        startReadiness()
      } catch { cancel(); onFailure?("Pane could not be moved into the sidebar: \(error)") }
      return
    }
    if interaction.destination.isSidebar { cancelGesture(); return }
    switch drag.end(at: point, current: configuration?.projection.snapshot ?? frozen.projection.snapshot) {
    case .click:
      let click = self.click; cancel(); click?()
    case .move(let intent):
      guard interaction.destination.intent == intent else { cancelGesture(); return }
      do {
        guard interaction.destination.intent == intent, let surfaces, let source = frozen.projection.tabIDsByPaneID[intent.sourceID],
          let target = frozen.projection.tabIDsByPaneID[intent.targetID],
          let sourceID = Int32(exactly: source), let targetID = Int32(exactly: target) else {
          throw PaneLayoutError.invalidMove
        }
        let started = trace?.beginSpan()
        defer { trace?.finishSpan(.paneDragCommit, startedAt: started, nativeRevision: Int(clamping: surfaces.snapshot.modelRevision)) }
        // Clear the drag-only cue before commit can synchronously publish the
        // final layout and retarget the retained surfaces.
        chrome.dropPaneID = nil; chrome.pointer = nil
        guard interaction.beginCommit(.panes) else { throw PaneLayoutError.invalidMove }
        _ = try surfaces.commit(source: sourceID, target: targetID,
          zone: UInt32(PaneDropZone.allCases.firstIndex(of: intent.zone)!))
        committedCount += 1
        interaction.committed()
        configure(configuration, visibleFrames: visibleFrames, layoutRevision: visibleLayoutRevision)
        render()
        startReadiness()
      } catch { fail(error) }
    default: cancelGesture()
    }
  }
  private func retarget(_ frames: [String: CGRect]) {
    if let surfaces, !surfaces.committed, let frozen {
      do {
        if interaction.destination.isSidebar || interaction.destination == .outsideWindow || interaction.phase == .returning {
          // Tear-out captures and return handoffs must see authoritative sizes.
          try surfaces.suspendPreviews(nativeFrames(frozen.viewports))
        } else {
          let targets = frameSlots.map { slot in
            nativeFrame(slot, frame: frames[slot.id].map { slot.viewport(in: $0) } ?? frozen.viewports[slot.id]!)
          }
          try surfaces.preparePreviews(targets)
        }
      } catch { fail(error); return }
    }
    motion.retarget(to: frames, at: now(),
      duration: RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1000,
      reducedMotion: reducedMotion())
    render()
    guard motion.isAnimating, stopLink == nil, let root else { return }
    if #available(macOS 14, *) {
      let target = RadiusNativePaneTickTarget(self)
      let link = root.displayLink(target: target, selector: #selector(RadiusNativePaneTickTarget.tick(_:)))
      link.add(to: .main, forMode: .common)
      stopLink = { link.invalidate() }
    }
  }
  func render() {
    let started = trace?.beginSpan()
    defer { trace?.finishSpan(.paneDragFrame, startedAt: started, nativeRevision: Int(clamping: surfaces?.snapshot.modelRevision ?? 0)) }
    guard active, root?.window != nil, root?.isHiddenOrHasHiddenAncestor == false else { cancel(); return }
    tickCount += 1
    let sample = motion.sample(at: now())
    do {
      frameBuffer.removeAll(keepingCapacity: true)
      shadowFrames.removeAll(keepingCapacity: true)
      for slot in frameSlots {
        let pane: CGRect
        if (interaction.destination.isSidebar || interaction.destination == .outsideWindow), sidebarContentFrames?[slot.id] == nil,
          let original = frozen?.panes[slot.id], let root {
          // The lease requires every acquired ID until handoff. Park excluded
          // retained surfaces beyond the host clip; don't resize/hide real
          // WebContents or move pixels across the sidebar during animation.
          pane = Self.parkedPane(original, outside: root.bounds)
        } else if let frame = sample[slot.id]?.frame { pane = frame }
        else { throw PaneLayoutError.invalidGeometry }
        let headerless = Self.isHeaderlessExtraction(destination: interaction.destination,
          remainingPaneCount: sidebarContentFrames?.count ?? 0)
          && sidebarContentFrames?[slot.id] != nil
        frameBuffer.append(nativeFrame(slot, frame: slot.viewport(in: pane, headerless: headerless), headerless: headerless))
        shadowFrames[slot.id] = pane
        if let root {
          headerActions[slot.id]?.present(pane: pane, in: root,
            highlight: chrome.dropPaneID == slot.id ? chrome.highlightColor : nil)
          if headerless { headerActions[slot.id]?.isHidden = true }
        }
      }
      if frameBuffer != lastFrames {
        try surfaces?.update(frameBuffer)
        swap(&frameBuffer, &lastFrames)
      }
      if let root { dragShadows?.present(shadowFrames, in: root) }
    } catch { fail(error); return }
    if !motion.isAnimating { stopLink?(); stopLink = nil }
    if interaction.phase == .returning && !motion.isAnimating {
      // Returning is a presentation handoff too. A metadata/geometry refresh
      // may still be awaiting its native receipt even though no layout mutated.
      // Keep retained pixels until the accepted AppKit pose can actually paint.
      startReadiness()
      checkReadiness()
    }
  }
  static func parkedPane(_ pane: CGRect, outside bounds: CGRect) -> CGRect {
    CGRect(x: bounds.maxX + 1, y: bounds.minY, width: pane.width, height: pane.height)
  }
  static func isHeaderlessExtraction(destination: RadiusNativeDragSession.Destination, remainingPaneCount: Int) -> Bool {
    remainingPaneCount == 1 && (destination.isSidebar || destination == .outsideWindow)
  }
  static func headerlessChrome(_ base: NativeBrowserPaneChrome) throws -> NativeBrowserPaneChrome {
    guard let image = emptyHeaderImage else { throw PaneLayoutError.invalidGeometry }
    return .init(titleImage: image, imageScale: base.imageScale, headerHeight: 0,
      cornerRadius: base.cornerRadius, borderWidth: 0, backgroundARGB: base.backgroundARGB, borderARGB: 0)
  }
  private static let emptyHeaderImage = CGContext(data: nil, width: 1, height: 1, bitsPerComponent: 8,
    bytesPerRow: 4, space: CGColorSpaceCreateDeviceRGB(),
    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)?.makeImage()

  private func nativeFrame(_ slot: RadiusNativePaneFrameSlot, frame: CGRect, headerless: Bool = false) -> NativeBrowserPaneFrame {
    let style = (headerless ? singletonChrome[slot.id] : nativeChrome[slot.id]).map {
      Self.previewStyle($0, isDropTarget: chrome.dropPaneID == slot.id,
        accentARGB: accentARGB, highlightARGB: highlightARGB)
    }
    return .init(tabID: slot.tabID, frame: frame, chrome: style)
  }
  static func previewStyle(_ base: NativeBrowserPaneChrome, isDropTarget: Bool,
    accentARGB: UInt32, highlightARGB: UInt32) -> NativeBrowserPaneChrome {
    var style = base
    // No synthetic separator/focus border on lifted or settling panes.
    // Normal card chrome resumes only after the compositor handoff.
    style.borderWidth = isDropTarget ? 2 : 0
    style.borderARGB = isDropTarget ? accentARGB : 0
    style.highlightARGB = isDropTarget ? highlightARGB : 0
    return style
  }
  private func nativeFrames(_ frames: [String: CGRect]) -> [NativeBrowserPaneFrame] {
    frameSlots.compactMap { slot in
      frames[slot.id].map { nativeFrame(slot, frame: $0) }
    }
  }
  private func startReadiness() {
    handoffDeadline.begin(at: now())
    guard readiness == nil else { return }
    // This is a bounded post-drop readiness check, not an animation/input delay.
    // No display link runs while waiting on a slow renderer.
    readiness = Timer(timeInterval: 0.02, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated { self?.checkReadiness() }
    }
    RunLoop.main.add(readiness!, forMode: .common)
  }
  // The timer and deterministic tests enter the same readiness state machine.
  func checkReadiness() {
    if interaction.phase == .returning {
      if handoffDeadline.hasExpired(at: now()) { recoverHandoff(); return }
      guard !motion.isAnimating else { return }
      let ready = canFinishPresentation?() == true
      trace?.recordCommand(.paneDragReturnReadiness, commandId: previewOperation ?? "",
        action: ready ? "ready" : "waiting", nativeRevision: nil, nativeLayoutRevision: nil)
      guard ready, let surfaces, let frozen else { return }
      do {
        dragShadows?.isHidden = true
        onPreparePresentationHandoff?()
        if try surfaces.finishReturning(nativeFrames(frozen.viewports)) { cancel() }
      } catch { fail(error) }
      return
    }
    guard let surfaces, surfaces.committed else { return }
    if handoffDeadline.hasExpired(at: now()) { recoverHandoff(); return }
    // The compositor's page receipt does not acknowledge AppKit's chrome
    // geometry. Keep the complete drag presentation until both are ready.
    guard canFinishPresentation?() == true else { return }
    if interaction.awaitingSidebar {
      guard visibleLayoutRevision == surfaces.snapshot.layoutRevision, !visibleFrames.isEmpty else { return }
      do {
        dragShadows?.isHidden = true
        onPreparePresentationHandoff?()
        if try surfaces.finishSidebar(visibleFrames) { cancel() }
      } catch { fail(error) }
      return
    }
    guard !motion.isAnimating, let finalFrames else { return }
    do {
      dragShadows?.isHidden = true
      onPreparePresentationHandoff?()
      if try surfaces.finish(nativeFrames(finalFrames)) { cancel() }
    } catch { fail(error) }
  }
  private func removeMonitor() { if let monitor { NSEvent.removeMonitor(monitor) }; monitor = nil }
  private func recoverHandoff() {
    // The semantic drop already committed, or Escape changed no model state.
    // A slow renderer is not a rejected move. Retire our presentation/input
    // leases and restore accepted chrome; the browser keeps its current layout.
    trace?.recordCommand(.paneDragHandoffTimeout, commandId: previewOperation ?? "",
      action: interaction.phase == .returning ? "return" : interaction.awaitingSidebar ? "sidebar" : "drop",
      nativeRevision: surfaces.map { Int(clamping: $0.snapshot.modelRevision) },
      nativeLayoutRevision: surfaces.map { Int(clamping: $0.snapshot.layoutRevision) })
    cancel()
  }
  private func fail(_ error: any Error) {
    cancel()
    onFailure?("Pane movement was interrupted: \(error)")
  }
  func cancelGesture() {
    guard let frozen, presenting, surfaces?.committed != true else { cancel(); return }
    finishTearOut(.cancel)
    removeMonitor(); drag.cancel(); chrome.pointer = nil; chrome.dropPaneID = nil
    interaction.returnToSource(); onSidebarPreview?(nil, .zero, 0)
    singletonPreview.reset()
    startReadiness()
    retarget(frozen.panes)
  }
  func cancel(preservingTearOut: Bool = false) {
    showSidebarSingleton(nil, force: true)
    let wasActive = active
    finishTearOut(.cancel)
    removeMonitor(); stopLink?(); stopLink = nil; readiness?.invalidate(); readiness = nil
    handoffDeadline.reset()
    preparation?.invalidate(); preparation = nil
    // Returning/Escape and no-op drops release the same retained header layers
    // as successful commits. Publish accepted AppKit chrome first on these
    // paths too; native cancellation can present before the cleanup layout.
    if presenting, surfaces?.active == true, surfaces?.committed == false {
      dragShadows?.isHidden = true
      onPreparePresentationHandoff?()
    }
    if !preservingTearOut { interaction.reset() }
    dragCoordinator.finish(interaction)
    // The window adapter retains the committed operation; this presenter is
    // idle and must not suppress committed chrome or reset that operation later.
    if preservingTearOut { interaction = RadiusNativeDragSession() }
    for observer in observers { NotificationCenter.default.removeObserver(observer); NSWorkspace.shared.notificationCenter.removeObserver(observer) }
    observers.removeAll()
    surfaces?.cancel(); surfaces = nil
    nativeChrome.removeAll()
    singletonChrome.removeAll()
    dragShadows?.removeFromSuperview(); dragShadows = nil; shadowFrames.removeAll()
    for actions in headerActions.values { actions.removeFromSuperview() }
    headerActions.removeAll()
    frameSlots.removeAll(); frameBuffer.removeAll(); thumbnailStarted = nil; preparationStarted = nil
    previewOperation = nil
    chrome.clearMiniature()
    singletonPreview.reset()
    try? client?.close(); client = nil
    drag.cancel(); frozen = nil; finalFrames = nil; sidebarContentFrames = nil
    lastFrames = []; lastTarget = nil; click = nil
    chrome.removeFromSuperview(); chrome.pointer = nil; chrome.dropPaneID = nil
    onSidebarPreview?(nil, .zero, 0)
    if wasActive { onPresentation?(false) }
  }
}

extension RadiusNativePaneDragPresenter {
  @discardableResult func updatePreview(operation: String, dataURI: String?) -> Bool {
    // Empty operation is a privacy-policy invalidation, never an image update.
    if operation.isEmpty { chrome.setMiniatureImage(nil); previewOperation = nil; return true }
    guard active, operation == previewOperation else { return false }
    let image = RadiusNativeTabHoverPreview.image(dataURI)
    chrome.setMiniatureImage(image)
    trace?.finishSpan(.paneDragThumbnail, startedAt: thumbnailStarted,
      nativeRevision: Int(clamping: surfaces?.snapshot.modelRevision ?? 0))
    thumbnailStarted = nil
    return true
  }
}

/// Immutable, gesture-scoped geometry; no tree traversal or inset dictionary
/// construction is needed while sampling animation frames.
struct RadiusNativePaneFrameSlot {
  let id: String
  let tabID: Int32
  private let left: CGFloat, top: CGFloat, right: CGFloat, bottom: CGFloat
  init(id: String, tabID: Int32, pane: CGRect, viewport: CGRect) {
    self.id = id; self.tabID = tabID
    left = viewport.minX - pane.minX; top = viewport.minY - pane.minY
    right = pane.maxX - viewport.maxX; bottom = pane.maxY - viewport.maxY
  }
  func viewport(in pane: CGRect, headerless: Bool = false) -> CGRect {
    // A standalone page fills its rounded card, with no split-only border or
    // header reservation. The frozen split insets remain intact for re-entry.
    if headerless { return pane }
    return CGRect(x: pane.minX + left, y: pane.minY + top,
      width: max(1, pane.width - left - right), height: max(1, pane.height - top - bottom))
  }
}

@MainActor private final class RadiusNativePaneTickTarget: NSObject {
  weak var owner: RadiusNativePaneDragPresenter?
  init(_ owner: RadiusNativePaneDragPresenter) { self.owner = owner }
  @objc func tick(_ sender: AnyObject) { owner?.render() }
}

@MainActor enum RadiusNativePaneDragGround {
  static func place(_ backdrop: NSView, beneathCompositorIn container: NSView) {
    let material = container.subviews.compactMap { $0 as? NSVisualEffectView }.first
    (material ?? container).addSubview(backdrop, positioned: .below, relativeTo: nil)
  }
  static func restore(_ backdrop: NSView, to overlay: NSView) {
    if backdrop.superview !== overlay { overlay.addSubview(backdrop, positioned: .below, relativeTo: nil) }
  }
}

/// Sidebar placement is anchored to a complete row, never to a segment index.
/// Pin/group membership is preserved; incompatible sections are not targets.
struct RadiusNativePaneSidebarDrop: Equatable {
  let targetTabID: Int
  let after: Bool
  let marker: CGRect
  var insertionIndex: Int? = nil
  var acceptanceBounds: CGRect = .zero

  static func == (lhs: Self, rhs: Self) -> Bool {
    switch (lhs.insertionIndex, rhs.insertionIndex) {
    case (.some(let a), .some(let b)): return a == b
    case (.none, .none): return lhs.targetTabID == rhs.targetTabID && lhs.after == rhs.after
    default: return false
    }
  }

  static func resolve(point: CGPoint, bounds: CGRect, items: [RadiusTabPresentationItem],
    sourceTabID: Int) -> Self? {
    guard bounds.contains(point),
      let source = items.first(where: { $0.kind == .tab && $0.tabIds.contains(sourceTabID) }) else { return nil }
    let rows = items.filter { !$0.frame.isEmpty && $0.frame.intersects(bounds) }
      .sorted { $0.frame.minY < $1.frame.minY }
    guard let target = rows.first(where: { point.y < $0.frame.maxY }) ?? rows.last,
      target.kind == .tab, target.pinned == source.pinned, target.groupId == source.groupId,
      let anchor = target.tabIds.first(where: { $0 != sourceTabID }) else { return nil }
    let after = point.y >= target.frame.midY
    let marker = CGRect(x: max(bounds.minX + 4, target.frame.minX),
      y: (after ? target.frame.maxY : target.frame.minY) - 1,
      width: max(0, min(bounds.maxX - 4, target.frame.maxX) - max(bounds.minX + 4, target.frame.minX)),
      height: 2).intersection(bounds)
    guard !marker.isEmpty else { return nil }
    let index = items.filter { $0.kind == .tab && !$0.pinned }.firstIndex { $0.id == target.id }
    let previousEnd = rows.last(where: { $0.frame.maxY <= target.frame.minY })?.frame.maxY ?? bounds.minY
    let lower = after ? target.frame.midY : previousEnd
    let upper = after ? (target.id == rows.last?.id ? bounds.maxY : target.frame.maxY) : target.frame.midY
    return .init(targetTabID: anchor, after: after, marker: marker,
      insertionIndex: index.map { $0 + (after ? 1 : 0) },
      acceptanceBounds: CGRect(x: bounds.minX, y: lower, width: bounds.width, height: max(0, upper - lower)))
  }
}

/// Only the drop target gets a drag outline, on its actual animated frame.
/// Ordinary and settling panes never receive a synthetic border.
struct RadiusNativePaneDragChromePlan {
  struct Pane {
    let id: String
    let frame: CGRect
    let isDropTarget: Bool
    let accented: Bool
  }
  let panes: [Pane]
  init(frames: [String: CGRect], dropPaneID: String?) {
    let drop = dropPaneID.flatMap { frames[$0] == nil ? nil : $0 }
    panes = frames.keys.sorted().map { id in
      Pane(id: id, frame: frames[id]!, isDropTarget: id == drop,
        accented: id == drop)
    }
  }
}

/// Chrome only. The browser compositor paints retained guest surfaces beneath
/// this native overlay; the overlay also shields stale page input during motion.
@MainActor @objc(RadiusNativePaneMiniaturePanel) final class RadiusNativePaneMiniaturePanel: NSPanel {
  override var canBecomeKey: Bool { false }
  override var canBecomeMain: Bool { false }
}

@MainActor final class RadiusNativePaneDragChrome: NSView {
  // Production pane chrome lives in Viz with its page. The AppKit rendering
  // remains a reference raster for visual tests; only the drag label is live.
  var compositorOwnsPanes = false
  var accentColor = NSColor.controlAccentColor
  var highlightColor: NSColor { accentColor.withAlphaComponent(0.16) }
  static func argb(_ color: NSColor) -> UInt32 {
    let color = color.usingColorSpace(.sRGB) ?? color
    func byte(_ value: CGFloat) -> UInt32 { UInt32((max(0, min(1, value)) * 255).rounded()) }
    return byte(color.alphaComponent) << 24 | byte(color.redComponent) << 16 |
      byte(color.greenComponent) << 8 | byte(color.blueComponent)
  }
  var frames: [String: CGRect] = [:], titles: [String: String] = [:]
  var headerInsets: [String: CGFloat] = [:]
  var dark = false
  var pointer: CGPoint? { didSet { positionMiniature() } }
  var onMiniatureVisibilityChanged: ((Bool) -> Void)?
  private(set) var miniature: NSView?
  private(set) var miniaturePanel: RadiusNativePaneMiniaturePanel?
  // Match the shared tear-out card's shadow padding, not a second window shadow.
  static let miniatureShadowPadding: CGFloat = 32
  static func miniatureSize(sourceWindowSize: CGSize) -> CGSize {
    let width: CGFloat = 210
    let height = sourceWindowSize.width > 0 && sourceWindowSize.height > 80
      ? (sourceWindowSize.height - 80) * width / sourceWindowSize.width : 138.6
    return CGSize(width: width, height: max(1, height.rounded()))
  }
  func prepareMiniature(sourceWindowSize: CGSize) {
    clearMiniature()
    let view = RadiusPanePreviewCreate(CGRect(origin: .zero, size: Self.miniatureSize(sourceWindowSize: sourceWindowSize)), dark)
    view.setAccessibilityIdentifier("radius.pane-drag-miniature")
    view.setAccessibilityLabel("Dragging " + sourceTitle)
    view.isHidden = true
    addSubview(view)
    miniature = view
  }
  func setMiniatureImage(_ image: CGImage?) {
    guard let miniature else { return }
    RadiusPanePreviewSetImage(miniature, image.map { NSImage(cgImage: $0, size: .zero) })
    miniature.setAccessibilityValue(image == nil ? "placeholder" : "page-preview")
  }
  func clearMiniature() {
    if let panel = miniaturePanel { panel.parent?.removeChildWindow(panel); panel.orderOut(nil); panel.close() }
    miniaturePanel = nil
    miniature?.removeFromSuperview(); miniature = nil
  }
  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    if window == nil { miniaturePanel?.orderOut(nil) }
  }
  deinit {
    MainActor.assumeIsolated {
      if let panel = miniaturePanel {
        panel.parent?.removeChildWindow(panel); panel.orderOut(nil); panel.close()
      }
    }
  }
  static func miniatureScreenFrame(pointer: CGPoint, size: CGSize) -> CGRect {
    CGRect(x: pointer.x - size.width / 2, y: pointer.y - size.height / 2,
      width: size.width, height: size.height)
  }
  private func ensureMiniaturePanel(parent: NSWindow, card: NSView, frame: CGRect) -> RadiusNativePaneMiniaturePanel {
    if let panel = miniaturePanel { return panel }
    let padding = Self.miniatureShadowPadding
    let size = CGSize(width: card.frame.width + padding * 2, height: card.frame.height + padding * 2)
    let panel = RadiusNativePaneMiniaturePanel(contentRect: frame,
      styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    panel.isOpaque = false; panel.backgroundColor = .clear; panel.hasShadow = false
    panel.ignoresMouseEvents = true; panel.isMovable = false; panel.hidesOnDeactivate = true
    panel.isReleasedWhenClosed = false; panel.level = .popUpMenu
    panel.collectionBehavior = [.transient, .ignoresCycle, .fullScreenAuxiliary]
    let host = NSView(frame: CGRect(origin: .zero, size: size))
    host.wantsLayer = true; host.layer?.masksToBounds = false
    panel.contentView = host
    card.removeFromSuperview(); card.setFrameOrigin(CGPoint(x: padding, y: padding)); host.addSubview(card)
    panel.appearance = effectiveAppearance
    parent.addChildWindow(panel, ordered: .above)
    miniaturePanel = panel
    return panel
  }
  private func positionMiniature() {
    guard let miniature else { return }
    guard let pointer else {
      miniaturePanel?.orderOut(nil)
      if !miniature.isHidden {
        miniature.isHidden = true
        onMiniatureVisibilityChanged?(false)
      }
      return
    }
    // Same center-on-pointer placement as the detached tab card. Continuous
    // tracking is immediate; no easing or delayed input on this path.
    CATransaction.begin(); CATransaction.setDisableActions(true)
    if let window {
      let screenPoint = window.convertPoint(toScreen: convert(pointer, to: nil))
      let frame = Self.miniatureScreenFrame(pointer: screenPoint, size: miniature.frame.size)
      let panelFrame = frame.insetBy(dx: -Self.miniatureShadowPadding, dy: -Self.miniatureShadowPadding)
      let panel = ensureMiniaturePanel(parent: window, card: miniature, frame: panelFrame)
      panel.setFrame(panelFrame, display: true)
      if !panel.isVisible { panel.orderFrontRegardless() }
    } else {
      // Detached reference-raster tests have no WindowServer presentation.
      miniature.setFrameOrigin(Self.miniatureScreenFrame(pointer: pointer, size: miniature.frame.size).origin)
    }
    if miniature.isHidden {
      miniature.isHidden = false
      onMiniatureVisibilityChanged?(true)
    }
    CATransaction.commit()
  }
  var dropPaneID: String?
  var sourceTitle = ""
  override var isFlipped: Bool { true }
  override init(frame: NSRect) {
    super.init(frame: frame); wantsLayer = true
    setAccessibilityIdentifier("radius.pane-drag-preview")
    setAccessibilityElement(false)
  }
  convenience init() { self.init(frame: .zero) }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
  override func mouseDown(with event: NSEvent) {}
  override func draw(_ dirtyRect: NSRect) {
    guard !compositorOwnsPanes else { return }
    let background = dark ? NSColor(srgbRed: 0.13, green: 0.13, blue: 0.14, alpha: 1) : .windowBackgroundColor
    let attributes: [NSAttributedString.Key: Any] = [.font: RadiusNativeSplitTitleHeaderGeometry.titleFont,
      .foregroundColor: dark ? NSColor.white : NSColor.labelColor]
    let plan = RadiusNativePaneDragChromePlan(frames: frames, dropPaneID: dropPaneID)
    for pane in plan.panes {
      let id = pane.id, frame = pane.frame
      let header = CGRect(x: frame.minX, y: frame.minY, width: frame.width, height: headerInsets[id] ?? 36)
      let outline = RadiusNativeBrowserCardPath.rounded(frame, radius: RadiusNativePageCorners.radius)
      // A rounded stroke does not clip the rectangular header behind it.
      // Use the committed pane's corner contract for every animated pose.
      NSGraphicsContext.saveGraphicsState()
      let context = NSGraphicsContext.current?.cgContext
      context?.addPath(outline)
      context?.clip()
      background.setFill(); NSBezierPath(rect: header).fill()
      ((titles[id] ?? "Pane") as NSString).draw(in: header.insetBy(dx: 12, dy: 8), withAttributes: attributes)
      if pane.isDropTarget {
        highlightColor.setFill()
        context?.addPath(outline)
        context?.fillPath()
      }
      NSGraphicsContext.restoreGraphicsState()
      if pane.accented {
        context?.setStrokeColor(accentColor.cgColor)
        context?.setLineWidth(2)
        context?.addPath(outline)
        context?.strokePath()
      }
    }
  }
}
