import AppKit
import QuartzCore
import XCTest
@testable import RadiusNativeTabs

/// Production views in an unshown owned window. These are presentation and
/// command-contract tests, not browser E2E or compositor recording evidence.
@MainActor
final class RadiusNativeGroupHeaderDisclosureTests: XCTestCase {
  private let rotationKey = "radius.tab-chrome.rotation"

  private func model(id: String = "group", title: String = "Research", collapsed: Bool = false,
                     project: Bool = false, menu: Bool = false) -> RadiusNativeGroupHeaderChrome {
    .init(group: .init(id: id, name: title, tabIds: [1, 2],
      projectId: project ? "project" : nil), collapsed: collapsed,
      preview: .init(totalCount: 2), projectMenuSectionID: menu ? "section" : nil)
  }

  private func apply(_ model: RadiusNativeGroupHeaderChrome, to header: RadiusNativeGroupHeaderView,
                     reducedMotion: Bool = false) {
    header.apply(model, dark: false, rowFocused: false, dragging: false,
      draggingFromThisGroup: false, reducedMotion: reducedMotion, appearance: .radiusDefaults)
    header.layoutSubtreeIfNeeded()
  }

  private func withHeader(_ body: (RadiusNativeGroupHeaderView, NSWindow) throws -> Void) throws {
    _ = NSApplication.shared
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 360, height: 100),
      styleMask: [.borderless], backing: .buffered, defer: true)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let header = RadiusNativeGroupHeaderView(rasterizer: .init())
    header.frame = .init(x: 0, y: 0, width: 256, height: 34)
    try XCTUnwrap(window.contentView).addSubview(header)
    try body(header, window)
    XCTAssertFalse(window.isVisible)
    XCTAssertFalse(window.isKeyWindow)
  }

  private func disclosure(in header: RadiusNativeGroupHeaderView) throws -> RadiusNativeTabChromeButton {
    try XCTUnwrap(header.accessibleControls.compactMap { $0 as? RadiusNativeTabChromeButton }.first {
      $0.accessibilityIdentifier().hasSuffix(".disclosure")
    })
  }

  private func glyph(in button: RadiusNativeTabChromeButton) throws -> CAShapeLayer {
    try XCTUnwrap(button.layer?.sublayers?.compactMap { $0 as? CAShapeLayer }.first)
  }

  /// Draw the production label and actual stroked/rotated glyph into separate
  /// transparent bitmaps. Measure ink, not the label advance or button frame.
  private func paintedBounds(size: CGSize, draw: (CGContext) -> Void) throws -> CGRect {
    let scale: CGFloat = 4
    let width = Int(size.width * scale), height = Int(size.height * scale)
    let context = try XCTUnwrap(CGContext(data: nil, width: width, height: height,
      bitsPerComponent: 8, bytesPerRow: width * 4, space: CGColorSpaceCreateDeviceRGB(),
      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    context.scaleBy(x: scale, y: scale)
    draw(context)
    let data = try XCTUnwrap(context.data).assumingMemoryBound(to: UInt8.self)
    var minX = width, maxX = -1, minY = height, maxY = -1
    for y in 0..<height { for x in 0..<width where data[(y * width + x) * 4 + 3] > 32 {
      minX = min(minX, x); maxX = max(maxX, x); minY = min(minY, y); maxY = max(maxY, y)
    } }
    XCTAssertGreaterThanOrEqual(maxX, minX, "Expected real painted pixels")
    return CGRect(x: CGFloat(minX) / scale, y: CGFloat(minY) / scale,
      width: CGFloat(maxX - minX + 1) / scale, height: CGFloat(maxY - minY + 1) / scale)
  }

  func testPaintedChevronIsTightlyBesideActualResearchInk() throws {
    try withHeader { header, _ in
      for title in ["Research", "🧭 Research", "👩🏽‍💻 Research", "Research notes and documentation for the upcoming release"] {
        for collapsed in [false, true] {
          apply(model(title: title, collapsed: collapsed), to: header, reducedMotion: true)
          let label = try XCTUnwrap(header.subviews.compactMap { $0 as? RadiusNativeTabLabel }.first)
          let button = try disclosure(in: header)
          let shape = try glyph(in: button)
          let textInk = try paintedBounds(size: label.bounds.size) { context in
            NSGraphicsContext.saveGraphicsState()
            NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
            label.draw(label.bounds)
            NSGraphicsContext.restoreGraphicsState()
          }.offsetBy(dx: label.frame.minX, dy: label.frame.minY)
          let arrowInk = try paintedBounds(size: button.bounds.size) { context in
            context.translateBy(x: shape.position.x, y: shape.position.y)
            context.concatenate(CATransform3DGetAffineTransform(shape.transform))
            context.translateBy(x: -shape.bounds.midX, y: -shape.bounds.midY)
            context.addPath(shape.path!)
            context.setStrokeColor(NSColor.black.cgColor)
            context.setLineWidth(shape.lineWidth); context.setLineCap(.round); context.setLineJoin(.round)
            context.strokePath()
          }.offsetBy(dx: button.frame.minX, dy: button.frame.minY)
          let gap = arrowInk.minX - textInk.maxX
          print("Painted group disclosure: title=\(title), collapsed=\(collapsed), gap=\(gap)pt")
          XCTAssertGreaterThanOrEqual(gap, 3, "Do not touch the painted name")
          // Tail truncation can leave up to one glyph advance after the last
          // ellipsis pixel. Short names have no such layout slack.
          let truncated = (label.stringValue as NSString).size(withAttributes: [.font: label.font]).width > label.bounds.width
          let maximumGap: CGFloat = (truncated ? 13 : 8) + (collapsed ? 2 : 0)
          XCTAssertLessThanOrEqual(gap, maximumGap,
            "Actual \(title) ink gap \(gap)pt must stay close to the name")
          XCTAssertEqual(button.frame.size, CGSize(width: 22, height: 22))
          XCTAssertGreaterThanOrEqual(arrowInk.minX, button.frame.minX)
          XCTAssertLessThanOrEqual(arrowInk.maxX, button.frame.maxX)
        }
      }
    }
  }

  func testDisclosureIsCenteredInHoverBackgroundAndKeepsRotationPivotStable() throws {
    try withHeader { header, _ in
      apply(model(), to: header, reducedMotion: true)
      header.setPointerHovered(true)
      let arrow = try disclosure(in: header)
      let layer = try glyph(in: arrow)
      let pivot = layer.position
      arrow.mouseEntered(with: NSEvent())
      let background = try XCTUnwrap(arrow.layer)
      XCTAssertGreaterThan(try XCTUnwrap(background.backgroundColor).alpha, 0)
      XCTAssertEqual(pivot, CGPoint(x: background.bounds.midX, y: background.bounds.midY))
      apply(model(collapsed: true), to: header, reducedMotion: true)
      XCTAssertEqual(layer.position, pivot, "Rotate in place; do not orbit the target center")
      for button in header.accessibleControls.compactMap({ $0 as? RadiusNativeTabChromeButton }) where button !== arrow {
        XCTAssertEqual(try glyph(in: button).position, CGPoint(x: button.bounds.midX, y: button.bounds.midY))
      }
    }
  }

  func testCenteredDisclosureInkStaysInsideTargetThroughoutInterruptedRotation() throws {
    try withHeader { header, _ in
      apply(model(), to: header, reducedMotion: true)
      let arrow = try disclosure(in: header)
      let shape = try glyph(in: arrow)
      let stroked = try XCTUnwrap(shape.path).copy(strokingWithWidth: shape.lineWidth,
        lineCap: .round, lineJoin: .round, miterLimit: 10)
      let pivot = shape.position
      // Reversals can start at any presentation angle in this sweep.
      for step in 0...90 {
        let angle = -CGFloat(step) * .pi / 180
        var transform = CGAffineTransform(translationX: pivot.x, y: pivot.y)
          .rotated(by: angle).translatedBy(x: -shape.bounds.midX, y: -shape.bounds.midY)
        let ink = try XCTUnwrap(stroked.copy(using: &transform)).boundingBoxOfPath
        XCTAssertGreaterThanOrEqual(ink.minX, 0, "Clipped ink at \(step) degrees")
        XCTAssertLessThanOrEqual(ink.maxX, arrow.bounds.maxX)
        XCTAssertGreaterThanOrEqual(ink.minY, 0)
        XCTAssertLessThanOrEqual(ink.maxY, arrow.bounds.maxY)
      }
      apply(model(collapsed: true), to: header)
      apply(model(), to: header)
      XCTAssertEqual(shape.position, pivot)
      XCTAssertEqual(shape.animationKeys(), [rotationKey])
      XCTAssertEqual(shape.animation(forKey: rotationKey)?.duration,
        RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000)
    }
  }

  func testLargerTitleTruncatesBeforeRightDisclosureAcrossWidthsAndCollapseStates() throws {
    try withHeader { header, _ in
      for title in ["Research", String(repeating: "Long group title ", count: 12)] {
        for width: CGFloat in [170, 210, 238, 256, 350] {
          header.frame.size.width = width
          for collapsed in [false, true] {
            apply(model(title: title, collapsed: collapsed), to: header, reducedMotion: true)
            let label = try XCTUnwrap(header.subviews.compactMap { $0 as? RadiusNativeTabLabel }.first)
            let arrow = try disclosure(in: header)
            let action = try XCTUnwrap(header.accessibleControls.last)
            XCTAssertEqual(label.font.pointSize, 13)
            XCTAssertEqual(label.lineBreakMode, .byTruncatingTail)
            XCTAssertEqual(label.stringValue, title)
            XCTAssertGreaterThan(label.frame.width, 0)
            XCTAssertLessThanOrEqual(label.frame.maxX, arrow.frame.minX)
            XCTAssertEqual(arrow.frame.size, CGSize(width: 22, height: 22))
            XCTAssertLessThanOrEqual(arrow.frame.maxX + 2, action.frame.minX)
            let naturalWidth = ceil((title as NSString).size(withAttributes: [.font: label.font]).width)
            let availableWidth = action.frame.minX - 2 - arrow.frame.width - label.frame.minX
            XCTAssertEqual(label.frame.width, min(naturalWidth, availableWidth), accuracy: 0.001)
            XCTAssertEqual(arrow.frame.minX, label.frame.maxX, accuracy: 0.001,
              "Disclosure follows the visible title, not the trailing action column")
            XCTAssertEqual(arrow.alphaValue, 0, "Idle disclosure is paint-hidden without changing geometry")
            XCTAssertFalse(arrow.isHidden)
            XCTAssertEqual(action.alphaValue, 0, "Do not change close-hover behavior")
            XCTAssertEqual(arrow.accessibilityLabel(), collapsed ? "Expand tab group" : "Collapse tab group")
            XCTAssertEqual(arrow.accessibilityValue() as? Int, collapsed ? 0 : 1)
            let point = arrow.convert(.init(x: arrow.bounds.midX, y: arrow.bounds.midY), to: header.superview)
            XCTAssertFalse(header.hitTest(point) === arrow)
            XCTAssertNil(model(collapsed: collapsed).leadingGlyph,
              "The left favicon identity must not become a second chevron")
          }
        }
      }
    }
  }

  func testAdjacentDisclosureTracksRenameEmojiAndResizeWithoutMovingActionsOrFavicons() throws {
    try withHeader { header, window in
      var commands: [RadiusNativeGroupCommand] = []
      header.onCommand = { commands.append($0) }
      for title in ["Research", "🧭", "👩🏽‍💻", "", "A", String(repeating: "Documentation ", count: 20), "Research"] {
        apply(model(title: title), to: header, reducedMotion: true)
        let arrow = try disclosure(in: header)
        let label = try XCTUnwrap(header.subviews.compactMap { $0 as? RadiusNativeTabLabel }.first)
        let leading = try XCTUnwrap(header.accessibleControls.first)
        let action = try XCTUnwrap(header.accessibleControls.last)
        let displayTitle = model(title: title).displayTitle
        XCTAssertEqual(label.stringValue, displayTitle, "An emoji identity is not duplicated in the text column")
        let naturalWidth = ceil((displayTitle as NSString).size(withAttributes: [.font: label.font]).width)
        for width: CGFloat in [350, 170, 256] {
          header.frame.size.width = width
          header.layoutSubtreeIfNeeded()
          let availableWidth = action.frame.minX - 2 - 22 - label.frame.minX
          XCTAssertEqual(label.frame.width, min(naturalWidth, availableWidth), accuracy: 0.001)
          XCTAssertEqual(arrow.frame.minX, label.frame.maxX, accuracy: 0.001)
          XCTAssertEqual(action.frame.maxX, width - 7, accuracy: 0.001)
          XCTAssertEqual(leading.frame, CGRect(x: 4, y: 5, width: 26, height: 24))
          XCTAssertGreaterThanOrEqual(arrow.frame.minX, leading.frame.maxX)
          XCTAssertTrue(window.makeFirstResponder(nil)); header.refreshFocus()
          XCTAssertEqual(arrow.alphaValue, 0)
          XCTAssertEqual(arrow.accessibilityRole(), .disclosureTriangle)
          XCTAssertTrue(window.makeFirstResponder(arrow), "Moved disclosure remains keyboard focusable")
          header.refreshFocus()
          XCTAssertEqual(arrow.alphaValue, 1)
          XCTAssertTrue(window.firstResponder === arrow)
          let point = arrow.convert(.init(x: arrow.bounds.midX, y: arrow.bounds.midY), to: header.superview)
          XCTAssertTrue(header.hitTest(point) === arrow)
          arrow.performClick(nil)
          XCTAssertEqual(commands.last, .toggleCollapsed)
        }
      }
      XCTAssertEqual(commands.count, 21)
    }
  }

  func testDisclosureRequestsCommandImmediatelyWithoutInventingCollapsedState() throws {
    try withHeader { header, _ in
      apply(model(), to: header)
      var commands: [RadiusNativeGroupCommand] = []
      header.onCommand = { commands.append($0) }
      let arrow = try disclosure(in: header)
      arrow.performClick(nil)
      XCTAssertEqual(commands, [.toggleCollapsed])
      XCTAssertEqual(arrow.accessibilityValue() as? Int, 1,
        "Only a native snapshot may change the collapsed presentation")
      XCTAssertNil(try glyph(in: arrow).animation(forKey: rotationKey))
      apply(model(collapsed: true), to: header)
      XCTAssertEqual(arrow.accessibilityValue() as? Int, 0)
    }
  }

  func testRotationUsesSharedTimingAndNoOpSnapshotDoesNotRestartIt() throws {
    try withHeader { header, _ in
      apply(model(), to: header)
      let layer = try glyph(in: disclosure(in: header))
      layer.speed = 0
      apply(model(collapsed: true), to: header)
      let animation = try XCTUnwrap(layer.animation(forKey: rotationKey)?.copy() as? CABasicAnimation)
      XCTAssertEqual(animation.duration, RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000)
      XCTAssertEqual(animation.fromValue as? Double, 0)
      XCTAssertEqual(animation.toValue as? Double, -.pi / 2)
      animation.timeOffset = 0.031
      layer.add(animation, forKey: rotationKey)
      apply(model(collapsed: true), to: header)
      XCTAssertEqual(layer.animation(forKey: rotationKey)?.timeOffset, 0.031)
      apply(model(), to: header)
      let reversed = try XCTUnwrap(layer.animation(forKey: rotationKey) as? CABasicAnimation)
      XCTAssertEqual(reversed.toValue as? Double, 0)
      XCTAssertEqual(reversed.duration, animation.duration)
      XCTAssertEqual(layer.animationKeys(), [rotationKey], "Retarget the single rotation, never queue movement")
      XCTAssertTrue(CATransform3DIsIdentity(layer.transform))
    }
  }

  func testReversalUsesCurrentPresentationOrSettledAngle() throws {
    // Unshown windows may not have a compositor presentation layer. Verify
    // the same fallback contract without claiming frame-by-frame evidence.
    try withHeader { header, _ in
      apply(model(), to: header)
      let layer = try glyph(in: disclosure(in: header))
      apply(model(collapsed: true), to: header)
      let sampled = (layer.presentation()?.value(forKeyPath: "transform.rotation.z") as? NSNumber)?.doubleValue
      apply(model(), to: header)
      let reversed = try XCTUnwrap(layer.animation(forKey: rotationKey) as? CABasicAnimation)
      XCTAssertEqual(try XCTUnwrap(reversed.fromValue as? Double), sampled ?? -.pi / 2, accuracy: 0.001)
    }
  }

  func testReducedMotionAndReusedGroupSnapAndClearExistingRotation() throws {
    try withHeader { header, _ in
      apply(model(), to: header)
      let layer = try glyph(in: disclosure(in: header))
      layer.speed = 0
      apply(model(collapsed: true), to: header)
      XCTAssertNotNil(layer.animation(forKey: rotationKey))
      apply(model(collapsed: true), to: header, reducedMotion: true)
      XCTAssertNil(layer.animation(forKey: rotationKey))
      apply(model(), to: header, reducedMotion: true)
      XCTAssertNil(layer.animation(forKey: rotationKey))
      XCTAssertTrue(CATransform3DIsIdentity(layer.transform))
      apply(model(collapsed: true), to: header)
      XCTAssertNotNil(layer.animation(forKey: rotationKey))
      apply(model(id: "replacement"), to: header)
      XCTAssertNil(layer.animation(forKey: rotationKey))
      XCTAssertTrue(CATransform3DIsIdentity(layer.transform))
    }
  }

  func testProjectMenuAndCloseVisibilityArePreservedWhenHeaderIsReused() throws {
    try withHeader { header, _ in
      apply(model(), to: header)
      XCTAssertEqual(try disclosure(in: header).alphaValue, 0)
      for collapsed in [false, true] {
        apply(model(collapsed: collapsed, project: true, menu: true), to: header)
        let arrow = try disclosure(in: header)
        XCTAssertFalse(arrow.isHidden)
        XCTAssertEqual(arrow.alphaValue, 0)
        XCTAssertEqual(arrow.accessibilityValue() as? Int, collapsed ? 0 : 1)
        XCTAssertTrue(header.accessibleControls[2] === header.projectMenu)
      }
      XCTAssertEqual(header.projectMenu.alphaValue, 0)
      XCTAssertEqual(header.accessibleControls.last?.alphaValue, 0)
      apply(model(), to: header)
      XCTAssertEqual(try disclosure(in: header).alphaValue, 0)
      XCTAssertEqual(header.accessibleControls.last?.alphaValue, 0)
    }
  }
}
