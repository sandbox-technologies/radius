import AppKit
import QuartzCore
import RadiusBrowserBridge
import RadiusPaneKit

/// Sidebar drags borrow the same native surface lease as title drags. This
/// object owns pixels only; the sidebar session retains input/commit ownership.
@MainActor final class RadiusNativeSingletonSurface: NSObject {
  let configuration: RadiusNativePaneDragPresenter.Configuration
  private let client: NativeBrowserClient
  private let surface: NativeBrowserPaneDrag
  private let slot: RadiusNativePaneFrameSlot
  private let chrome: NativeBrowserPaneChrome
  private let previewChrome: NativeBrowserPaneChrome
  private weak var root: NSView?
  private var drop: RadiusNativeSingletonSplit
  private let placeholder = RadiusNativeSingletonSplitPreview(frame: .zero)
  private var motion = PaneMotion()
  private var preparation: Timer?
  private var stopLink: (() -> Void)?
  private var deadline = CACurrentMediaTime() + 2
  private enum Phase { case preview, awaitingLayout, awaitingFrame, finished }
  private var phase = Phase.preview
  private var committedConfiguration: RadiusNativePaneDragPresenter.Configuration?
  var committing: Bool { phase == .awaitingLayout || phase == .awaitingFrame }
  private(set) var presenting = false
  var onPresentation: ((Bool) -> Void)?
  var onFinished: (() -> Void)?
  var canFinishPresentation: (() -> Bool)?
  var onPreparePresentationHandoff: (() -> Void)?

  init(configuration: RadiusNativePaneDragPresenter.Configuration, drop: RadiusNativeSingletonSplit,
    root: NSView, source: NSView, header: CGImage?, scale: CGFloat) throws {
    self.configuration = configuration; self.drop = drop; self.root = root
    guard let id = configuration.projection.snapshot.root.paneIDs.first,
      let pane = configuration.panes[id], let viewport = configuration.viewports[id],
      let tab = Int32(exactly: drop.source) else { throw PaneLayoutError.invalidGeometry }
    slot = .init(id: id, tabID: tab, pane: pane, viewport: viewport)
    // A singleton has no header. Keep native rounded-card styling with a zero
    // height title image; never synthesize a visible strip just to acquire a lease.
    guard let emptyTitle = CGContext(data: nil, width: 1, height: 1, bitsPerComponent: 8,
      bytesPerRow: 4, space: CGColorSpaceCreateDeviceRGB(),
      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)?.makeImage() else { throw PaneLayoutError.invalidGeometry }
    let titleImage = header ?? emptyTitle
    chrome = .init(titleImage: titleImage, imageScale: scale, headerHeight: viewport.minY - pane.minY,
      cornerRadius: RadiusNativePageCorners.radius, borderWidth: 0,
      backgroundARGB: RadiusNativePaneDragChrome.argb(configuration.dark
        ? NSColor(srgbRed: 0.13, green: 0.13, blue: 0.14, alpha: 1) : .windowBackgroundColor), borderARGB: 0)
    // The sidebar preview draws a live source header above this surface.
    previewChrome = .init(titleImage: configuration.sourceTab == nil ? titleImage : emptyTitle, imageScale: scale,
      headerHeight: RadiusNativeSingletonSplitPreview.viewport(in: pane).minY - pane.minY,
      cornerRadius: chrome.cornerRadius, borderWidth: 0, backgroundARGB: chrome.backgroundARGB, borderARGB: 0)
    client = try NativeBrowserClient(nativeContentView: Unmanaged.passUnretained(source).toOpaque())
    let snapshot = try client.readSnapshot()
    guard snapshot.layoutRevision == configuration.projection.snapshot.revision else { throw PaneLayoutError.staleRevision }
    surface = try NativeBrowserPaneDrag(client: client, frames: [.init(tabID: tab, frame: viewport, chrome: chrome)], expecting: snapshot)
    super.init()
    client.onObservation = { [weak self] result in
      guard let self else { return }
      // Creation may publish intermediate observations. Once mouse-up accepts
      // the operation, only the validated split + frame handoff ends the lease.
      if self.committing { return }
      guard case .success(let observed) = result,
        observed.modelRevision == self.surface.snapshot.modelRevision,
        observed.layoutRevision == self.surface.snapshot.layoutRevision else {
        self.cancel(); self.onFinished?(); return
      }
    }
  }

  func update(_ drop: RadiusNativeSingletonSplit) {
    guard phase == .preview else { return }
    let changed = self.drop != drop
    self.drop = drop
    if !presenting { prepare(); return }
    if changed { retarget() }
  }
  func beginCommit(_ accepted: RadiusNativeSingletonSplit) throws {
    guard phase == .preview, presenting, accepted == drop else { throw PaneLayoutError.staleRevision }
    motion.settle(); render()
    guard presenting else { throw PaneLayoutError.staleRevision }
    phase = .awaitingLayout
    deadline = CACurrentMediaTime() + 2
    let timer = Timer(timeInterval: 0.02, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated { self?.finishWhenReady() }
    }
    preparation = timer; RunLoop.main.add(timer, forMode: .common)
  }
  func configureCommitted(_ next: RadiusNativePaneDragPresenter.Configuration?) {
    guard committing else { return }
    committedConfiguration = next.flatMap { drop.accepts($0) ? $0 : nil }
  }
  private func finishWhenReady() {
    guard committing else { return }
    do {
      guard CACurrentMediaTime() < deadline, root?.window != nil,
        root?.isHiddenOrHasHiddenAncestor == false else { throw PaneLayoutError.staleRevision }
      guard let next = committedConfiguration else { return }
      let observed = try client.readSnapshot()
      if phase == .awaitingLayout {
        guard observed.layoutRevision == next.projection.snapshot.revision,
          observed.tabCount == surface.snapshot.tabCount + 1 else { return }
        try surface.adoptCommittedLayout(observed)
        phase = .awaitingFrame
      }
      guard observed.modelRevision == surface.snapshot.modelRevision,
        observed.layoutRevision == surface.snapshot.layoutRevision else { throw PaneLayoutError.staleRevision }
      guard canFinishPresentation?() == true,
        let id = next.projection.tabIDsByPaneID.first(where: { $0.value == drop.source })?.key,
        let viewport = next.viewports[id] else { return }
      onPreparePresentationHandoff?()
      if try surface.finish([.init(tabID: slot.tabID, frame: viewport, chrome: previewChrome)]) {
        cancel(); onFinished?()
      }
    } catch { cancel(); onFinished?() }
  }
  private func prepare() {
    guard let root else { cancel(); return }
    do {
      let original = NativeBrowserPaneFrame(tabID: slot.tabID,
        frame: configuration.viewports[slot.id]!, chrome: chrome)
      guard try surface.isPrepared([original]) else {
        guard CACurrentMediaTime() < deadline else { throw PaneLayoutError.staleRevision }
        if preparation == nil {
          let timer = Timer(timeInterval: 0.02, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.prepare() }
          }
          preparation = timer; RunLoop.main.add(timer, forMode: .common)
        }
        return
      }
      preparation?.invalidate(); preparation = nil
      presenting = true
      motion.retarget(to: [slot.id: configuration.panes[slot.id]!], at: CACurrentMediaTime(), reducedMotion: true)
      onPresentation?(true)
      retarget()
    } catch { cancel(); onFinished?() }
  }
  private func retarget() {
    guard let root else { cancel(); return }
    placeholder.show(drop, in: root, dark: configuration.dark, accent: configuration.accentColor,
      sourceTab: configuration.sourceTab)
    motion.retarget(to: [slot.id: drop.sourceFrame], at: CACurrentMediaTime(),
      duration: RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1000,
      reducedMotion: NSWorkspace.shared.accessibilityDisplayShouldReduceMotion)
    render()
    if motion.isAnimating, stopLink == nil, #available(macOS 14, *) {
      let target = RadiusNativeSingletonSurfaceTick(self)
      let link = root.displayLink(target: target, selector: #selector(RadiusNativeSingletonSurfaceTick.tick(_:)))
      link.add(to: .main, forMode: .common)
      stopLink = { link.invalidate() }
    }
  }
  fileprivate func render() {
    guard presenting, phase == .preview else { return }
    do {
      if NSWorkspace.shared.accessibilityDisplayShouldReduceMotion { motion.settle() }
      guard root?.window != nil, root?.isHiddenOrHasHiddenAncestor == false,
        let pane = motion.sample(at: CACurrentMediaTime())[slot.id]?.frame else { throw PaneLayoutError.staleRevision }
      placeholder.presentSource(frame: pane)
      try surface.update([.init(tabID: slot.tabID,
        frame: RadiusNativeSingletonSplitPreview.viewport(in: pane), chrome: previewChrome)])
      if !motion.isAnimating { stopLink?(); stopLink = nil }
    } catch { cancel(); onFinished?() }
  }
  func cancel() {
    phase = .finished
    preparation?.invalidate(); preparation = nil
    stopLink?(); stopLink = nil
    client.onObservation = nil
    surface.cancel(); try? client.close()
    placeholder.reset()
    let wasPresenting = presenting; presenting = false
    if wasPresenting { onPresentation?(false) }
  }
  deinit { MainActor.assumeIsolated { cancel() } }
}

@MainActor private final class RadiusNativeSingletonSurfaceTick: NSObject {
  weak var owner: RadiusNativeSingletonSurface?
  init(_ owner: RadiusNativeSingletonSurface) { self.owner = owner }
  @objc func tick(_ sender: AnyObject) { owner?.render() }
}
