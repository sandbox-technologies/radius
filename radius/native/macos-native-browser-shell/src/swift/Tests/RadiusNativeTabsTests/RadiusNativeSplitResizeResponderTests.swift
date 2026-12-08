import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativeSplitResizeResponderTests: XCTestCase {
  private final class Pane: NSView {
    override var acceptsFirstResponder: Bool { true }
  }
  private final class Window: NSWindow {
    var keyForTest = true
    override var isKeyWindow: Bool { keyForTest }
  }

  private func mouse(_ type: NSEvent.EventType, x: CGFloat = 100) throws -> NSEvent {
    try XCTUnwrap(NSEvent.mouseEvent(with: type, location: CGPoint(x: x, y: 100),
      modifierFlags: [], timestamp: 0, windowNumber: 0, context: nil,
      eventNumber: 0, clickCount: 1, pressure: 1))
  }

  private func fixture(key: Bool = true) -> (NSWindow, Pane, RadiusNativeSplitResizeHandleView) {
    _ = NSApplication.shared
    // Exercise key-window responder policy without activating an application
    // or making a test window visible on the user's desktop.
    let window = Window(contentRect: CGRect(x: 0, y: 0, width: 800, height: 600),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.keyForTest = key
    window.isReleasedWhenClosed = false
    let pane = Pane(frame: CGRect(x: 0, y: 0, width: 390, height: 600))
    let handle = RadiusNativeSplitResizeHandleView(frame: CGRect(x: 390, y: 0, width: 8, height: 600))
    window.contentView!.addSubview(pane)
    window.contentView!.addSubview(handle)
    handle.update(geometry: .init(splitId: "split", beforeIndex: 0, axis: .horizontal,
      frame: handle.frame, sizes: [0.5, 0.5], flexSpaceLength: 792), dark: false)
    XCTAssertTrue(window.makeFirstResponder(pane))
    return (window, pane, handle)
  }

  func testCommitNoOpCancelAndRemovalRestoreTheBorrowedResponder() throws {
    for ending in ["commit", "no-op", "cancel", "remove"] {
      let (window, pane, handle) = fixture()
      defer { window.close() }
      var phases: [RadiusNativeSplitResizePhase] = []
      var reentered = false
      handle.onEvent = { event in
        phases.append(event.phase)
        if event.phase == .commit || event.phase == .cancel {
          XCTAssertTrue(window.firstResponder === pane, ending)
          XCTAssertFalse(handle.debugIsDragging, "finish must precede reentrant callbacks")
          if !reentered {
            reentered = true
            handle.cancelActiveDrag()
          }
        }
      }
      handle.mouseDown(with: try mouse(.leftMouseDown))
      XCTAssertTrue(window.firstResponder === handle)
      if ending == "commit" { handle.mouseDragged(with: try mouse(.leftMouseDragged, x: 150)) }
      switch ending {
      case "cancel": handle.cancelOperation(nil)
      case "remove": handle.removeFromSuperview()
      default: handle.mouseUp(with: try mouse(.leftMouseUp, x: ending == "commit" ? 150 : 100))
      }
      XCTAssertTrue(window.firstResponder === pane, ending)
      XCTAssertEqual(phases.filter { $0 == .commit || $0 == .cancel }.count, 1)
      XCTAssertFalse(handle.debugIsDragging)
    }
  }

  func testCompletionDoesNotStealFocusFromAnotherControl() throws {
    let (window, _, handle) = fixture()
    defer { window.close() }
    let other = Pane(frame: CGRect(x: 400, y: 0, width: 390, height: 600))
    window.contentView!.addSubview(other)
    handle.mouseDown(with: try mouse(.leftMouseDown))
    XCTAssertTrue(window.makeFirstResponder(other))
    handle.cancelActiveDrag()
    XCTAssertTrue(window.firstResponder === other)
  }

  func testNonKeyWindowDragLeavesTheExistingResponderUntouched() throws {
    let (window, pane, handle) = fixture(key: false)
    defer { window.close() }
    handle.mouseDown(with: try mouse(.leftMouseDown))
    XCTAssertTrue(window.firstResponder === pane)
    handle.mouseDragged(with: try mouse(.leftMouseDragged, x: 150))
    handle.mouseUp(with: try mouse(.leftMouseUp, x: 150))
    XCTAssertTrue(window.firstResponder === pane)
    XCTAssertFalse(handle.debugIsDragging)
  }

  func testRejectedBeginRestoresFocusWithoutEmittingACommit() throws {
    let (window, pane, handle) = fixture()
    defer { window.close() }
    var phases: [RadiusNativeSplitResizePhase] = []
    handle.onEvent = { event in
      phases.append(event.phase)
      if event.phase == .begin { handle.cancelActiveDrag(notify: false) }
    }
    handle.mouseDown(with: try mouse(.leftMouseDown))
    handle.mouseDragged(with: try mouse(.leftMouseDragged, x: 150))
    handle.mouseUp(with: try mouse(.leftMouseUp, x: 150))
    XCTAssertTrue(window.firstResponder === pane)
    XCTAssertEqual(phases, [.begin])
    XCTAssertFalse(handle.debugIsDragging)
  }

  func testCompletionDoesNotRestoreARemovedOrForeignView() throws {
    for foreign in [false, true] {
      let (window, pane, handle) = fixture()
      let otherWindow = NSWindow(contentRect: CGRect(x: 0, y: 0, width: 800, height: 600),
        styleMask: [.borderless], backing: .buffered, defer: false)
      otherWindow.isReleasedWhenClosed = false
      defer { window.close(); otherWindow.close() }
      handle.mouseDown(with: try mouse(.leftMouseDown))
      pane.removeFromSuperview()
      if foreign { otherWindow.contentView!.addSubview(pane) }
      handle.cancelActiveDrag()
      XCTAssertFalse(window.firstResponder === pane)
    }
  }
}
