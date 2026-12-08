import AppKit
import QuartzCore
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativeGroupNameLoadingTests: XCTestCase {
  private func descendants(_ view: NSView) -> [NSView] {
    view.subviews.flatMap { [$0] + descendants($0) }
  }

  func testLoadingDecodesOptionallyWithoutChangingEmojiName() throws {
    let absent = try JSONDecoder().decode(RadiusNativeTabGroup.self, from: Data(#"{"id":"g","name":"🧑🏽‍🚀"}"#.utf8))
    XCTAssertFalse(absent.nameLoading)
    let pending = try JSONDecoder().decode(RadiusNativeTabGroup.self, from: Data(#"{"id":"g","name":"🧑🏽‍🚀","nameLoading":true}"#.utf8))
    XCTAssertTrue(pending.nameLoading)
    XCTAssertEqual(pending.name, "🧑🏽‍🚀")
  }

  func testLoadingCoversFullHeaderWithoutChangingGeometryOrAccessibleControls() throws {
    // Offscreen NSViews only: no window, pointer movement, profile or capture.
    for name in ["A", "🧑🏽‍🚀", "🇯🇵", "Map"] {
      for collapsed in [false, true] {
        for projectID: String? in [nil, "project"] {
          let header = RadiusNativeGroupHeaderView(rasterizer: RadiusNativeGroupFaviconRasterizer())
          header.frame = CGRect(x: 0, y: 0, width: 260, height: 34)
          var settledLabelFrame: CGRect?
          var settledDisclosure: CGRect?
          for loading in [false, true, false, true, false] {
            let chrome = RadiusNativeGroupHeaderChrome(group: .init(id: "g", name: name,
              tabIds: [1], collapsed: collapsed, projectId: projectID, nameLoading: loading),
              collapsed: collapsed, preview: .init())
            header.apply(chrome, dark: false, rowFocused: false, dragging: false,
              draggingFromThisGroup: false, reducedMotion: true, appearance: .radiusDefaults)
            header.layoutSubtreeIfNeeded()
            let views = descendants(header)
            let label = try XCTUnwrap(views.compactMap { $0 as? RadiusNativeTabLabel }.first)
            XCTAssertFalse(views.contains { $0 is NSProgressIndicator }, "No favicon-slot spinner")
            let skeleton = try XCTUnwrap(views.first { $0.accessibilityIdentifier() == "radius.native-shell.group.g.naming" })
            let disclosure = try XCTUnwrap(views.first { $0.accessibilityIdentifier() == "radius.native-shell.group.g.disclosure" })
            XCTAssertEqual(label.stringValue, chrome.displayTitle)
            XCTAssertGreaterThanOrEqual(label.frame.width, ceil((chrome.displayTitle as NSString).size(withAttributes: [.font: label.font]).width))
            if let settledLabelFrame { XCTAssertEqual(label.frame, settledLabelFrame) }
            else { settledLabelFrame = label.frame }
            if let settledDisclosure { XCTAssertEqual(disclosure.frame, settledDisclosure) }
            else { settledDisclosure = disclosure.frame }
            XCTAssertEqual(skeleton.isHidden, !loading)
            XCTAssertFalse(label.isHidden, "Reduced Motion leaves the live title readable")
            let skeletonBox = skeleton.convert(skeleton.bounds, to: header)
            XCTAssertEqual(skeletonBox, header.bounds)
            let identity = try XCTUnwrap(header.accessibleControls.first)
            XCTAssertTrue(skeletonBox.contains(identity.frame))
            XCTAssertFalse(identity.isHidden)
            XCTAssertEqual(skeleton.layer?.animationKeys() ?? [], [], "Reduced Motion is static")
            XCTAssertFalse(skeleton.isAccessibilityElement(), "One status via the row's exposed toggle help")
            if !disclosure.isHidden {
              XCTAssertTrue(skeletonBox.contains(disclosure.frame))
              let overlap = label.frame.intersection(disclosure.frame)
              XCTAssertTrue(overlap.isNull || overlap.width == 0 || overlap.height == 0,
                "The live title and disclosure must not share painted area (emoji-only titles have zero width)")
              // On S07 the skeleton must stay inside the same measured title
              // slot, never overlap its adjacent disclosure or favicon.
              XCTAssertGreaterThanOrEqual(disclosure.frame.minX, label.frame.maxX)
            }
            XCTAssertEqual(header.accessibleControls.first?.accessibilityHelp(), loading ? "Naming tab group" : nil)
            XCTAssertEqual(header.accessibleControls.filter { $0.accessibilityHelp() == "Naming tab group" }.count, loading ? 1 : 0)
          }
        }
      }
    }
  }

  func testGlyphOnlySweepAndBoundedLocalizedWaveRetainLiveControlGeometry() throws {
    let window = NSWindow(contentRect: CGRect(x: 0, y: 0, width: 260, height: 34),
      styleMask: .borderless, backing: .buffered, defer: false)
    let header = RadiusNativeGroupHeaderView(rasterizer: RadiusNativeGroupFaviconRasterizer())
    window.contentView = header
    header.frame = CGRect(x: 0, y: 0, width: 260, height: 34)
    let chrome = RadiusNativeGroupHeaderChrome(group: .init(id: "g", name: "🧑🏽‍🚀 Research", tabIds: [1],
      nameLoading: true), collapsed: false, preview: .init())
    header.apply(chrome, dark: false, rowFocused: false, dragging: false,
      draggingFromThisGroup: false, reducedMotion: false, appearance: .radiusDefaults)
    header.layoutSubtreeIfNeeded()
    let effect = try XCTUnwrap(descendants(header).compactMap { $0 as? RadiusNativeGroupNameSkeletonView }.first)
    XCTAssertFalse(effect.layer?.sublayers?.contains { $0.name == "header-wash" } ?? false,
      "Whitespace must never receive a rectangular color wash")
    let identity = try XCTUnwrap(effect.layer?.sublayers?.first { $0.name == "identity-color" })
    XCTAssertEqual(identity.frame, header.bounds)
    XCTAssertEqual(effect.layer?.masksToBounds, true, "Never paint child tab rows")
    XCTAssertNotNil(identity.mask?.animation(forKey: "chromatic-sweep"))
    XCTAssertEqual(identity.animation(forKey: "entry")?.duration,
      RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000)
    XCTAssertGreaterThan(effect.titleSliceCount, 1)
    XCTAssertLessThanOrEqual(effect.titleSliceCount, 96)
    let emoji = try XCTUnwrap(descendants(header).compactMap { $0 as? RadiusNativeGroupEmojiIdentityView }.first)
    XCTAssertFalse(emoji.isHidden)
    XCTAssertEqual(emoji.emoji, "🧑🏽‍🚀")
    let preview = try XCTUnwrap(descendants(header).compactMap { $0 as? RadiusNativeGroupFaviconPreviewView }.first)
    XCTAssertTrue(preview.isHidden, "Emoji owns identity during shimmer, not the stack")
    let contents = try XCTUnwrap(identity.mask?.mask?.contents)
    XCTAssertEqual(CFGetTypeID(contents as CFTypeRef), CGImage.typeID)
    let identityPixels = NSBitmapImageRep(cgImage: contents as! CGImage)
    XCTAssertEqual(identityPixels.colorAt(x: identityPixels.pixelsWide - 1, y: identityPixels.pixelsHigh / 2)!.alphaComponent, 0)
    let slices = try XCTUnwrap(effect.layer?.sublayers?.first { $0.name == "title-slices" }?.sublayers)
    let wave = try XCTUnwrap(slices.first?.animation(forKey: "localized-wave") as? CAKeyframeAnimation)
    XCTAssertEqual(wave.values?.count, 41)
    XCTAssertEqual(wave.duration, RadiusNativeGroupNameSkeletonView.shimmerDuration)
    XCTAssertEqual(wave.repeatCount, .infinity)
    let rasterContext = try XCTUnwrap(CGContext(data: nil, width: 260, height: 34,
      bitsPerComponent: 8, bytesPerRow: 260 * 4, space: CGColorSpaceCreateDeviceRGB(),
      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue))
    effect.layer?.render(in: rasterContext)
    let raster = NSBitmapImageRep(cgImage: try XCTUnwrap(rasterContext.makeImage()))
    for y in 0..<34 {
      for x in 240..<260 {
        XCTAssertEqual(raster.colorAt(x: x, y: y)!.alphaComponent, 0,
          "Actual composed overlay cannot paint trailing header whitespace")
      }
    }
    XCTAssertNil(effect.hitTest(CGPoint(x: 5, y: 5)))
    XCTAssertEqual(header.accessibleControls.filter { $0.accessibilityHelp() == "Naming tab group" }.count, 1)
    XCTAssertFalse(window.isVisible); XCTAssertFalse(window.isKeyWindow)
  }

  func testRepeatedPendingAndSplitOrCoalescedCompletionCancelOnManualReuseReducedMotionAndDetach() throws {
    let window = NSWindow(contentRect: CGRect(x: 0, y: 0, width: 260, height: 34),
      styleMask: .borderless, backing: .buffered, defer: false)
    let host = NSView(frame: window.contentView!.bounds)
    window.contentView = host
    let effect = RadiusNativeGroupNameSkeletonView(frame: host.bounds)
    host.addSubview(effect)
    func apply(_ loading: Bool, _ generation: Int?, title: String = "Research", reduced: Bool = false) {
      effect.apply(groupID: "g", loading: loading, generation: generation, title: title,
        dark: false, reducedMotion: reduced)
      effect.layoutSubtreeIfNeeded()
    }
    for splitPublication in [false, true] {
      effect.cancel()
      apply(false, nil)
      apply(true, nil)
      XCTAssertEqual(effect.phase, .pending)
      let band = try XCTUnwrap(effect.layer?.sublayers?.first?.mask)
      let originalStart = try XCTUnwrap(band.animation(forKey: "chromatic-sweep")?.beginTime)
      apply(true, nil)
      XCTAssertEqual(band.animation(forKey: "chromatic-sweep")?.beginTime, originalStart,
        "No-op publication must not reset the pending sweep")
      if splitPublication { apply(true, 1, title: "New research") }
      apply(false, 1, title: "New research")
      XCTAssertEqual(effect.phase, .reveal, "Success may publish before loading=false")
      let titleLayer = try XCTUnwrap(effect.layer?.sublayers?.first { $0.name == "title-slices" })
      XCTAssertEqual(titleLayer.animation(forKey: "completion")?.duration, RadiusNativeGroupNameSkeletonView.revealDuration)
      apply(true, 1, title: "New research")
      XCTAssertEqual(effect.phase, .pending, "New qualifying members interrupt the reveal")
      XCTAssertNil(titleLayer.animation(forKey: "completion"))
      apply(false, nil, title: "🧑🏽‍🚀")
      XCTAssertEqual(effect.phase, .idle, "Manual edit is cancellation, never automatic completion")
      XCTAssertTrue(effect.isHidden)
      apply(true, nil, reduced: true)
      XCTAssertEqual(effect.phase, .pending)
      let staticBand = try XCTUnwrap(effect.layer?.sublayers?.first?.mask as? CAGradientLayer)
      XCTAssertNil(staticBand.animation(forKey: "chromatic-sweep"))
      XCTAssertNotNil(staticBand.mask, "Reduced Motion still masks color to identity alpha")
      apply(false, 2, reduced: true)
      XCTAssertEqual(effect.phase, .idle, "No completion wave under Reduced Motion")
    }
    apply(true, nil)
    apply(false, 3)
    effect.apply(groupID: "replacement", loading: false, title: "Other", dark: false, reducedMotion: false)
    XCTAssertEqual(effect.phase, .idle)
    apply(true, nil)
    effect.removeFromSuperview()
    XCTAssertEqual(effect.phase, .idle)
    XCTAssertEqual(effect.titleSliceCount, 0)
    XCTAssertFalse(window.isVisible); XCTAssertFalse(window.isKeyWindow)
  }

  func testWaveEnvelopeIsLocalizedAndLeavesEdgesUndeformed() {
    XCTAssertEqual(RadiusNativeGroupNameSkeletonView.strength(x: 0.5, progress: 0.5, radius: 0.2), 1, accuracy: 0.0001)
    XCTAssertEqual(RadiusNativeGroupNameSkeletonView.strength(x: 0.1, progress: 0.5, radius: 0.2), 0)
    XCTAssertEqual(RadiusNativeGroupNameSkeletonView.strength(x: 0.9, progress: 0.5, radius: 0.2), 0)
    XCTAssertEqual(RadiusNativeGroupNameSkeletonView.strength(x: 0.5, progress: 0, radius: 0.2), 0)
    XCTAssertEqual(RadiusNativeGroupNameSkeletonView.strength(x: 0.5, progress: 1, radius: 0.2), 0)
  }

  func testTransparentArtworkContainsOnlyGlyphAndOvalIdentityAlphaInBothAppearances() throws {
    for dark in [false, true] {
      let parent = NSView(frame: CGRect(x: 0, y: 0, width: 180, height: 34))
      parent.wantsLayer = true
      parent.layer?.backgroundColor = NSColor.systemPink.cgColor
      let label = RadiusNativeTabLabel(frame: parent.bounds)
      label.stringValue = "O O"; label.font = .systemFont(ofSize: 13, weight: .semibold)
      label.textColor = dark ? .white : .black
      parent.addSubview(label)
      let title = try XCTUnwrap(RadiusNativeTransparentArtwork.render(label, scale: 2))
      let bitmap = NSBitmapImageRep(cgImage: title)
      func alpha(_ x: Int, _ y: Int) -> CGFloat { bitmap.colorAt(x: x, y: y)!.alphaComponent }
      XCTAssertEqual(title.width, 360); XCTAssertEqual(title.height, 68)
      for y in 0..<68 {
        for x in 100..<360 { XCTAssertEqual(alpha(x, y), 0, "Trailing whitespace must stay transparent") }
      }
      for y in [0, 1, 66, 67] {
        for x in 0..<360 { XCTAssertEqual(alpha(x, y), 0, "No ancestor or snapshot rectangle") }
      }
      let ink = (0..<68).flatMap { y in (0..<60).compactMap { x in alpha(x, y) > 0.5 ? CGPoint(x: x, y: y) : nil } }
      XCTAssertFalse(ink.isEmpty)
      // The first O must retain its transparent counter, not a filled glyph box.
      let first = ink.filter { $0.x < 21 }
      let minX = try XCTUnwrap(first.map(\.x).min()), maxX = try XCTUnwrap(first.map(\.x).max())
      let minY = try XCTUnwrap(first.map(\.y).min()), maxY = try XCTUnwrap(first.map(\.y).max())
      XCTAssertEqual(alpha(Int((minX + maxX) / 2), Int((minY + maxY) / 2)), 0)

      let icon = RadiusNativeGroupFaviconPreviewView(rasterizer: RadiusNativeGroupFaviconRasterizer())
      icon.frame = CGRect(x: 0, y: 0, width: 22, height: 22)
      parent.addSubview(icon)
      icon.apply(.init(sources: [], totalCount: 1), dark: dark)
      let iconImage = try XCTUnwrap(RadiusNativeTransparentArtwork.render(icon, scale: 2))
      let iconPixels = NSBitmapImageRep(cgImage: iconImage)
      for point in [CGPoint(x: 0, y: 0), CGPoint(x: 43, y: 0), CGPoint(x: 0, y: 43), CGPoint(x: 43, y: 43), CGPoint(x: 6, y: 6)] {
        XCTAssertEqual(iconPixels.colorAt(x: Int(point.x), y: Int(point.y))!.alphaComponent, 0,
          "Only oval favicon ink, no NSButton hover/background rectangle")
      }
      XCTAssertGreaterThan(iconPixels.colorAt(x: 22, y: 22)!.alphaComponent, 0)
    }
  }

  func testLeadingEmojiReplacesFaviconsWithoutChangingNativeNameOrProjectIdentity() throws {
    let emojis = ["🌐", "🧑🏽‍🚀", "🇯🇵", "1️⃣", "🏳️‍🌈", "❤️"]
    for emoji in emojis {
      for name in [emoji, "\(emoji) Research", "\(emoji)Research"] {
        let chrome = RadiusNativeGroupHeaderChrome(group: .init(id: "g", name: name, tabIds: [1]),
          collapsed: false, preview: .init(totalCount: 3))
        XCTAssertEqual(chrome.identityEmoji, emoji)
        XCTAssertEqual(chrome.displayTitle, name == emoji ? "" : "Research")
        XCTAssertEqual(chrome.title, name, "Native/AX/lifetime identity retains original Unicode name")
        let project = RadiusNativeGroupHeaderChrome(group: .init(id: "p", name: name, tabIds: [1], projectId: "project"),
          collapsed: false, preview: .init())
        XCTAssertNil(project.identityEmoji)
        XCTAssertEqual(project.displayTitle, name)
        XCTAssertEqual(project.leadingGlyph, .folderOpen)
      }
    }
    for name in ["Research", "1 Research", "# Research", "🇯 Research", "🏽 Research", "a\u{301}", "☺︎ Research"] {
      XCTAssertNil(RadiusNativeGroupHeaderChrome.splitIdentity(name).emoji, name)
      XCTAssertEqual(RadiusNativeGroupHeaderChrome.splitIdentity(name).text, name)
    }
  }

  func testEmojiIdentityReuseRestoresStackAndKeepsHitTargetFullAccessibleNameAndTransparentInk() throws {
    let header = RadiusNativeGroupHeaderView(rasterizer: RadiusNativeGroupFaviconRasterizer())
    header.frame = CGRect(x: 0, y: 0, width: 260, height: 34)
    var hitFrame: CGRect?
    for (index, name) in ["Research", "🧑🏽‍🚀 Research", "🇯🇵", "Research", "1️⃣ Docs"].enumerated() {
      let chrome = RadiusNativeGroupHeaderChrome(group: .init(id: "g\(index)", name: name, tabIds: [1, 2], nameLoading: true),
        collapsed: index % 2 == 0, preview: .init(totalCount: 2))
      header.apply(chrome, dark: false, rowFocused: false, dragging: false,
        draggingFromThisGroup: false, reducedMotion: true, appearance: .radiusDefaults)
      header.layoutSubtreeIfNeeded()
      let views = descendants(header)
      let emoji = try XCTUnwrap(views.compactMap { $0 as? RadiusNativeGroupEmojiIdentityView }.first)
      let preview = try XCTUnwrap(views.compactMap { $0 as? RadiusNativeGroupFaviconPreviewView }.first)
      let label = try XCTUnwrap(views.compactMap { $0 as? RadiusNativeTabLabel }.first)
      let leading = try XCTUnwrap(header.accessibleControls.first)
      if let hitFrame { XCTAssertEqual(leading.frame, hitFrame) } else { hitFrame = leading.frame }
      XCTAssertEqual(label.stringValue, chrome.displayTitle)
      XCTAssertEqual(emoji.emoji, chrome.identityEmoji ?? "")
      XCTAssertEqual(emoji.isHidden, chrome.identityEmoji == nil)
      XCTAssertEqual(preview.isHidden, chrome.identityEmoji != nil)
      XCTAssertTrue(leading.accessibilityLabel()?.contains(name) == true)
      XCTAssertFalse(emoji.isAccessibilityElement())
      XCTAssertNil(emoji.hitTest(.zero))
      if chrome.identityEmoji != nil {
        let pixels = NSBitmapImageRep(cgImage: try XCTUnwrap(RadiusNativeTransparentArtwork.render(emoji, scale: 2)))
        for point in [CGPoint(x: 0, y: 0), CGPoint(x: 43, y: 43)] {
          XCTAssertEqual(pixels.colorAt(x: Int(point.x), y: Int(point.y))!.alphaComponent, 0)
        }
      }
    }
  }
}
