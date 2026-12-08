import AppKit
import CoreGraphics
import Foundation
import RadiusPaneKit

public struct RadiusNativeSplitResizeResolution: Equatable, Sendable {
  public let sizes: [Double]
  public let appliedDelta: CGFloat
}

public enum RadiusNativeSplitResizeResolver {
  public static let minimumPaneFraction = 0.12

  public static func resolve(
    startSizes: [Double],
    beforeIndex: Int,
    delta: CGFloat,
    flexSpaceLength: CGFloat,
    minimumPaneFraction: Double = minimumPaneFraction
  ) -> RadiusNativeSplitResizeResolution? {
    guard let result = PaneDividerResize.resolve(weights: startSizes, beforeIndex: beforeIndex,
      delta: delta, availableLength: flexSpaceLength, minimumFraction: minimumPaneFraction) else { return nil }
    return RadiusNativeSplitResizeResolution(
      sizes: result.weights,
      appliedDelta: result.appliedDelta
    )
  }
}

struct RadiusNativeSplitResizeEvent: Equatable, Sendable {
  let sessionId: String
  let sequence: Int
  let phase: RadiusNativeSplitResizePhase
  let splitId: String
  let beforeIndex: Int
  let sizes: [Double]
}

private final class RadiusNativeSplitResizeAffordanceView: NSView {
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
}

struct RadiusNativeSplitResizeTarget: Equatable, Sendable {
  let splitId: String
  let axis: RadiusNativeSplitAxis
  let childCount: Int
  let sizes: [Double]
}

enum RadiusNativeSplitResizeTree {
  static func target(
    splitId: String,
    in layout: RadiusNativeTabLayout
  ) -> RadiusNativeSplitResizeTarget? {
    let activeSlot = layout.slots.first(where: { $0.id == layout.activeSlotId })
      ?? layout.slots.first
    guard let activeSlot else { return nil }
    return target(splitId: splitId, in: activeSlot.root)
  }

  static func normalizedSizesEqual(
    _ left: [Double],
    _ right: [Double],
    tolerance: Double = 0.000_001
  ) -> Bool {
    guard left.count == right.count, !left.isEmpty else { return false }
    let leftTotal = left.reduce(0, +)
    let rightTotal = right.reduce(0, +)
    guard leftTotal > 0, rightTotal > 0 else { return false }
    return left.indices.allSatisfy { index in
      abs((left[index] / leftTotal) - (right[index] / rightTotal)) <= tolerance
    }
  }

  private static func target(
    splitId: String,
    in node: RadiusNativeTabSlotNode
  ) -> RadiusNativeSplitResizeTarget? {
    switch node {
    case .leaf:
      return nil
    case .split(let id, let axis, let children, let sizes):
      if id == splitId {
        return RadiusNativeSplitResizeTarget(
          splitId: id,
          axis: axis,
          childCount: children.count,
          sizes: resolvedSizes(sizes, count: children.count)
        )
      }
      for child in children {
        if let result = target(splitId: splitId, in: child) { return result }
      }
      return nil
    }
  }

  private static func resolvedSizes(_ sizes: [Double]?, count: Int) -> [Double] {
    guard count > 0 else { return [] }
    guard
      let sizes,
      sizes.count == count,
      sizes.allSatisfy({ $0.isFinite && $0 > 0 })
    else { return Array(repeating: 1 / Double(count), count: count) }
    return sizes
  }
}

@MainActor
final class RadiusNativeSplitResizeHandleView: RadiusNativeInteractiveView {
  var onEvent: ((RadiusNativeSplitResizeEvent) -> Void)?

  private let affordanceView = RadiusNativeSplitResizeAffordanceView(frame: .zero)
  private var geometry: RadiusNativeSplitDividerGeometry?
  private var trackingAreaRef: NSTrackingArea?
  private var hovered = false
  private weak var borrowedResponder: NSResponder?
  private weak var responderWindow: NSWindow?
  private var activeSession: (
    id: String,
    sequence: Int,
    startPoint: CGPoint,
    startSizes: [Double],
    latestSizes: [Double],
    splitId: String,
    beforeIndex: Int,
    axis: RadiusNativeSplitAxis,
    flexSpaceLength: CGFloat
  )?

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    wantsLayer = true
    layer?.backgroundColor = NSColor.clear.cgColor
    affordanceView.wantsLayer = true
    affordanceView.layer?.cornerRadius = 1.5
    affordanceView.layer?.backgroundColor = NSColor.secondaryLabelColor.cgColor
    addSubview(affordanceView)
    setAccessibilityRole(.splitter)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override var acceptsFirstResponder: Bool { true }
  var debugIsDragging: Bool { activeSession != nil }
  var activeSessionId: String? { activeSession?.id }

  override func layout() {
    super.layout()
    guard let geometry else {
      affordanceView.frame = .zero
      return
    }
    affordanceView.frame = geometry.axis == .horizontal
      ? CGRect(x: floor((bounds.width - 3) / 2), y: floor(bounds.height * 0.14), width: 3, height: floor(bounds.height * 0.72))
      : CGRect(x: floor(bounds.width * 0.14), y: floor((bounds.height - 3) / 2), width: floor(bounds.width * 0.72), height: 3)
  }

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    if let trackingAreaRef { removeTrackingArea(trackingAreaRef) }
    let tracking = NSTrackingArea(
      rect: bounds,
      options: [.activeInKeyWindow, .mouseEnteredAndExited, .inVisibleRect],
      owner: self,
      userInfo: nil
    )
    addTrackingArea(tracking)
    trackingAreaRef = tracking
  }

  override func resetCursorRects() {
    guard let geometry else { return }
    addCursorRect(
      bounds,
      cursor: geometry.axis == .horizontal ? .resizeLeftRight : .resizeUpDown
    )
  }

  override func mouseEntered(with event: NSEvent) {
    hovered = true
    updatePresentation()
  }

  override func mouseExited(with event: NSEvent) {
    hovered = false
    updatePresentation()
  }

  override func mouseDown(with event: NSEvent) {
    guard let geometry, geometry.flexSpaceLength > 0 else { return }
    cancelActiveDrag()
    // Only a key window can route Escape here. Background presentation must
    // not blur a guest merely to borrow a keyboard responder it cannot use.
    if let window, window.isKeyWindow {
      if window.firstResponder !== self {
        borrowedResponder = window.firstResponder
        responderWindow = window
      }
      window.makeFirstResponder(self)
    }
    let session = (
      id: UUID().uuidString,
      sequence: 0,
      startPoint: event.locationInWindow,
      startSizes: geometry.sizes,
      latestSizes: geometry.sizes,
      splitId: geometry.splitId,
      beforeIndex: geometry.beforeIndex,
      axis: geometry.axis,
      flexSpaceLength: geometry.flexSpaceLength
    )
    activeSession = session
    updatePresentation()
    onEvent?(
      RadiusNativeSplitResizeEvent(
        sessionId: session.id,
        sequence: session.sequence,
        phase: .begin,
        splitId: session.splitId,
        beforeIndex: session.beforeIndex,
        sizes: session.startSizes
      )
    )
  }

  override func mouseDragged(with event: NSEvent) {
    guard var session = activeSession else { return }
    let delta = session.axis == .horizontal
      ? event.locationInWindow.x - session.startPoint.x
      : session.startPoint.y - event.locationInWindow.y
    guard let resolution = RadiusNativeSplitResizeResolver.resolve(
      startSizes: session.startSizes,
      beforeIndex: session.beforeIndex,
      delta: delta,
      flexSpaceLength: session.flexSpaceLength
    ) else { return }
    if resolution.sizes == session.latestSizes { return }
    session.sequence += 1
    session.latestSizes = resolution.sizes
    activeSession = session
    onEvent?(
      RadiusNativeSplitResizeEvent(
        sessionId: session.id,
        sequence: session.sequence,
        phase: .update,
        splitId: session.splitId,
        beforeIndex: session.beforeIndex,
        sizes: session.latestSizes
      )
    )
  }

  override func mouseUp(with event: NSEvent) {
    guard var session = activeSession else { return }
    session.sequence += 1
    let changed = session.latestSizes != session.startSizes
    activeSession = nil
    restoreBorrowedResponder()
    updatePresentation()
    onEvent?(
      RadiusNativeSplitResizeEvent(
        sessionId: session.id,
        sequence: session.sequence,
        phase: changed ? .commit : .cancel,
        splitId: session.splitId,
        beforeIndex: session.beforeIndex,
        sizes: session.latestSizes
      )
    )
  }

  override func cancelOperation(_ sender: Any?) {
    cancelActiveDrag()
  }

  override func viewWillMove(toWindow newWindow: NSWindow?) {
    if window !== newWindow { cancelActiveDrag() }
    super.viewWillMove(toWindow: newWindow)
  }

  func update(geometry: RadiusNativeSplitDividerGeometry, dark: Bool) {
    self.geometry = geometry
    toolTip = geometry.axis == .horizontal
      ? "Resize split panes horizontally"
      : "Resize split panes vertically"
    setAccessibilityLabel(toolTip)
    setAccessibilityOrientation(geometry.axis == .horizontal ? .vertical : .horizontal)
    affordanceView.layer?.backgroundColor = (
      dark ? NSColor.white.withAlphaComponent(0.42) : NSColor.black.withAlphaComponent(0.34)
    ).cgColor
    resetCursorRects()
    needsLayout = true
    updatePresentation()
  }

  func cancelActiveDrag(notify: Bool = true) {
    guard var session = activeSession else { return }
    session.sequence += 1
    activeSession = nil
    restoreBorrowedResponder()
    updatePresentation()
    if notify {
      onEvent?(
        RadiusNativeSplitResizeEvent(
          sessionId: session.id,
          sequence: session.sequence,
          phase: .cancel,
          splitId: session.splitId,
          beforeIndex: session.beforeIndex,
          sizes: session.startSizes
        )
      )
    }
  }

  private func restoreBorrowedResponder() {
    defer {
      borrowedResponder = nil
      responderWindow = nil
    }
    // The divider borrows keyboard focus for Escape during a pointer gesture.
    // Never override a newer focus choice, retain a guest view, or transfer a
    // responder that was removed or moved into another native window.
    guard let window = responderWindow, window.firstResponder === self,
      let previous = borrowedResponder as? NSView, previous.window === window,
      !previous.isHiddenOrHasHiddenAncestor
    else { return }
    window.makeFirstResponder(previous)
  }

  private func updatePresentation() {
    affordanceView.alphaValue = activeSession != nil || hovered ? 1 : 0
  }
}
