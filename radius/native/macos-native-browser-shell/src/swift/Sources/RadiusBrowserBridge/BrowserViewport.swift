import AppKit

public enum BrowserViewError: Error { case unattached, invalidGeometry }

@MainActor
public final class BrowserViewport: NSObject {
  private let client: NativeBrowserClient
  private weak var root: NSView?
  private weak var target: NSView?
  private var shown: NativeBrowserWindowObservation?
  private var previous: [NativeBrowserViewport]?
  private var leased = false
  private var pendingFocus: Int32?
  private let report: (any Error) -> Void

  init(client: NativeBrowserClient, root: NSView, report: @escaping (any Error) -> Void) {
    self.client = client
    self.root = root
    self.report = report
  }

  public func attach(to view: NSView) throws {
    guard let root, root.window != nil, view === root || view.isDescendant(of: root) else {
      throw BrowserViewError.unattached
    }
    if !leased {
      _ = try client.acquireViewportOwnership()
      leased = true
    }
    NotificationCenter.default.removeObserver(self)
    target = view
    var ancestor: NSView? = view
    while let current = ancestor {
      current.postsFrameChangedNotifications = true
      current.postsBoundsChangedNotifications = true
      for name in [NSView.frameDidChangeNotification, NSView.boundsDidChangeNotification] {
        NotificationCenter.default.addObserver(self, selector: #selector(resized), name: name, object: current)
      }
      if current === root { break }
      ancestor = current.superview
    }
    previous = nil
    try layout()
  }

  public func detach() throws {
    stop()
    guard leased else { return }
    // Clearing every pane has no displayed geometry to preserve. A command
    // may already have advanced native state ahead of the observer.
    let clear = try client.presentation([], expecting: client.readSnapshot(),
                                        viewportState: client.readViewportSnapshot())
    let receipt = try client.execute(clear)
    guard receipt.succeeded else { throw NativeBrowserFailure(receipt.command.status) }
  }

  func stop() {
    pendingFocus = nil
    NotificationCenter.default.removeObserver(self)
    target = nil
    previous = nil
  }

  func requestFocus(_ id: Int32) {
    if target != nil { pendingFocus = id }
  }

  func update(_ next: NativeBrowserWindowObservation) {
    if pendingFocus != next.snapshot.activeWebContentsID { pendingFocus = nil }
    if shown?.snapshot.layoutRevision != next.snapshot.layoutRevision { previous = nil }
    shown = next
    resized()
  }

  @objc private func resized() {
    do { try layout() } catch { report(error) }
  }

  /// Call after hiding or reparenting a custom content view.
  public func layout() throws {
    guard let target, let shown, let root else { return }
    guard target.window === root.window, !target.isHiddenOrHasHiddenAncestor,
          let active = shown.layout.activeSlotIndex else { return try send([], from: shown) }
    var rect = target.convert(target.bounds.intersection(target.visibleRect), to: root)
    if rect.isEmpty { return try send([], from: shown) }
    if !root.isFlipped { rect.origin.y = root.bounds.maxY - rect.maxY }
    else { rect.origin.y -= root.bounds.minY }
    rect.origin.x -= root.bounds.minX
    let panes = try Self.project(shown.layout.nodes, root: shown.layout.slots[active].rootNodeIndex, in: rect)
    try send(panes, from: shown)
    // Explicit selection may leave every split rectangle unchanged. Wait for
    // the selected pane's observation and successful attachment before focus.
    guard let id = pendingFocus, id == shown.snapshot.activeWebContentsID,
          panes.contains(where: { $0.webContentsID == id }) else { return }
    pendingFocus = nil
    let focus = try client.focusingViewport(id, expecting: shown.snapshot,
                                            viewportState: client.readViewportSnapshot())
    let receipt = try client.execute(focus)
    guard receipt.succeeded else { throw NativeBrowserFailure(receipt.command.status) }
  }

  private func send(_ panes: [NativeBrowserViewport], from shown: NativeBrowserWindowObservation) throws {
    guard previous != panes else { return }
    let receipt = try client.present(panes, from: shown)
    guard receipt.succeeded else { throw NativeBrowserFailure(receipt.command.status) }
    previous = panes
  }

  // Round shared boundaries rather than individual widths so odd-sized splits tile exactly.
  static func project(_ nodes: [NativeBrowserLayoutNode], root: Int, in rect: CGRect) throws -> [NativeBrowserViewport] {
    var result: [NativeBrowserViewport] = []
    func visit(_ index: Int, _ bounds: CGRect) throws {
      guard !bounds.isEmpty else { return }
      let node = nodes[index]
      if let id = node.webContentsID {
        guard let x = Int32(exactly: bounds.minX.rounded()), let y = Int32(exactly: bounds.minY.rounded()),
              let width = Int32(exactly: bounds.maxX.rounded() - bounds.minX.rounded()),
              let height = Int32(exactly: bounds.maxY.rounded() - bounds.minY.rounded()) else {
          throw BrowserViewError.invalidGeometry
        }
        if width > 0 && height > 0 {
          result.append(.init(webContentsID: id, x: x, y: y, width: width, height: height))
        }
        return
      }
      let horizontal = node.kind == .horizontal
      let total = node.children.reduce(0.0) { $0 + ($1.size ?? 1) }
      guard total > 0, total.isFinite else { throw BrowserViewError.invalidGeometry }
      var consumed = 0.0
      var start = horizontal ? bounds.minX : bounds.minY
      for child in node.children {
        consumed += child.size ?? 1
        let end = horizontal ? bounds.minX + bounds.width * (consumed / total)
                             : bounds.minY + bounds.height * (consumed / total)
        var part = bounds
        if horizontal { part.origin.x = start; part.size.width = end - start }
        else { part.origin.y = start; part.size.height = end - start }
        try visit(child.nodeIndex, part)
        start = end
      }
    }
    try visit(root, rect)
    return result
  }
}
