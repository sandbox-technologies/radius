import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativeDimensionalIconTests: XCTestCase {
  private final class Canvas: NSView {
    var dark = false
    override var isFlipped: Bool { true }
    override func draw(_ dirtyRect: NSRect) {
      NSColor(srgbRed: dark ? 0.19 : 0.93, green: dark ? 0.19 : 0.93,
        blue: dark ? 0.22 : 0.95, alpha: 1).setFill()
      bounds.fill()
    }
  }

  func testFolderArtworkIsCachedFullColorAndHasStableCanvas() throws {
    for expanded in [false, true] {
      let image = try XCTUnwrap(RadiusNativeProjectFolderIcon.image(expanded: expanded))
      XCTAssertFalse(image.isTemplate)
      XCTAssertEqual(image.size, .init(width: 24, height: 24))
      XCTAssertTrue(image === RadiusNativeProjectFolderIcon.image(expanded: expanded))
      for side in [16, 18, 20, 24] {
        let pixels = try raster(image, size: side, scale: 2)
        var bluePixels = 0
        for y in 0..<pixels.pixelsHigh { for x in 0..<pixels.pixelsWide {
          let color = try XCTUnwrap(pixels.colorAt(x: x, y: y)?.usingColorSpace(.sRGB))
          if color.alphaComponent > 0.9 && color.blueComponent > color.redComponent + 0.15 { bluePixels += 1 }
        } }
        XCTAssertGreaterThan(bluePixels, side * side, "Blue must remain recognizable at \(side)pt")
        XCTAssertEqual(pixels.colorAt(x: 0, y: 0)?.alphaComponent, 0)
      }
    }
    XCTAssertFalse(RadiusNativeProjectFolderIcon.image(expanded: false) === RadiusNativeProjectFolderIcon.image(expanded: true))
  }

  func testFolderBodyStaysOpaqueBlueWhenSVGGradientPaintIsUnavailable() throws {
    for svg in [RadiusNativeProjectFolderArtwork.closed, RadiusNativeProjectFolderArtwork.open] {
      // The Electron host can draw SVG strokes while dropping paint-server
      // fills. Model that failure without letting the shadow count as a fill.
      let withoutGradients = svg.replacingOccurrences(of: #"fill="url\(#[^)]+\)""#, with: "fill=\"none\"", options: .regularExpression)
      XCTAssertNotEqual(withoutGradients, svg)
      XCTAssertFalse(withoutGradients.contains("fill=\"url("))
      let image = try XCTUnwrap(NSImage(data: Data(withoutGradients.utf8)))
      for side in [16, 18, 20, 24] { for scale in [1, 2] {
        let bitmap = try raster(image, size: side, scale: scale)
        let front = try XCTUnwrap(bitmap.colorAt(x: side * scale / 2,
          y: Int(Double(side * scale) * 0.65))?.usingColorSpace(.sRGB))
        XCTAssertEqual(front.alphaComponent, 1, accuracy: 0.01)
        XCTAssertGreaterThan(front.blueComponent - front.redComponent, 0.4)
        XCTAssertGreaterThan(front.greenComponent, 0.7)
      } }
    }
  }

  func testFolderStatesStayUprightWithALevelBaseline() throws {
    var closedBaseline: Int?
    for expanded in [false, true] {
      let image = try XCTUnwrap(RadiusNativeProjectFolderIcon.image(expanded: expanded))
      let bitmap = try raster(image, size: 24, scale: 2)
      func bottom(at x: Int) throws -> Int {
        for y in stride(from: bitmap.pixelsHigh - 1, through: 0, by: -1) {
          let color = try XCTUnwrap(bitmap.colorAt(x: x, y: y)?.usingColorSpace(.sRGB))
          if color.alphaComponent > 0.8 && color.blueComponent > color.redComponent + 0.15 { return y }
        }
        XCTFail("Expected filled folder body")
        return 0
      }
      let slope = try bottom(at: 36) - bottom(at: 12)
      XCTAssertEqual(slope, 0, "Both states sit on a level bottom edge")
      // Both silhouettes rest at y=20; allow one pixel of rim antialiasing.
      if let closedBaseline { XCTAssertLessThanOrEqual(abs(try bottom(at: 24) - closedBaseline), 1) }
      else { closedBaseline = try bottom(at: 24) }
      if expanded {
        // The original open front panel is symmetric, with a level top edge.
        let svg = RadiusNativeProjectFolderArtwork.open
        let expression = try NSRegularExpression(pattern: #"<path data-radius-folder-solid="front"[^>]+/>"#)
        let match = try XCTUnwrap(expression.firstMatch(in: svg, range: NSRange(svg.startIndex..., in: svg)))
        let range = try XCTUnwrap(Range(match.range, in: svg))
        let front = try XCTUnwrap(NSImage(data: Data(("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"64\" height=\"64\" viewBox=\"0 0 24 24\">" + svg[range] + "</svg>").utf8)))
        let pixels = try raster(front, size: 24, scale: 2)
        func top(at x: Int) throws -> Int {
          try XCTUnwrap((0..<48).first { (pixels.colorAt(x: x, y: $0)?.alphaComponent ?? 0) > 0.8 })
        }
        XCTAssertEqual(try top(at: 36), try top(at: 12), "No directional tilt")
        XCTAssertFalse(svg.contains("data-radius-folder-perspective"))
        XCTAssertFalse(svg.contains("transform="))
      }
      for side in [16, 18, 20, 24] { for scale in [1, 2] {
        let pixels = try raster(image, size: side, scale: scale)
        for i in 0..<side * scale {
          for (x, y) in [(i, 0), (i, side * scale - 1), (0, i), (side * scale - 1, i)] {
            // At 1x the downsampler can spread a faint antialias fringe into
            // the margin. No opaque body may touch the canvas boundary.
            XCTAssertLessThanOrEqual(pixels.colorAt(x: x, y: y)?.alphaComponent ?? 1, scale == 1 ? 0.3 : 0.02,
              "Preserve canvas padding at \(side)pt / \(scale)x")
          }
        }
      } }
    }
  }

  func testProjectFolderKeepsGroupDisclosureHitTargetAndTitleColumnOnReuse() throws {
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 320, height: 120),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let header = RadiusNativeGroupHeaderView(rasterizer: RadiusNativeGroupFaviconRasterizer())
    header.frame = .init(x: 0, y: 0, width: 300, height: 34)
    window.contentView?.addSubview(header)
    let folder = try XCTUnwrap(header.subviews.flatMap(\.subviews).compactMap { $0 as? RadiusNativeProjectFolderIconView }.first)
    var titleFrame: CGRect?
    for project in [true, false, true] { for collapsed in [true, false] { for dark in [false, true] {
      let state = RadiusNativeGroupHeaderChrome(group: .init(id: "project", name: "radius", tabIds: [],
        projectId: project ? "owned-project" : nil), collapsed: collapsed, preview: .init())
      header.apply(state, dark: dark, rowFocused: false, dragging: false, draggingFromThisGroup: false,
        reducedMotion: true, appearance: .radiusDefaults)
      header.layoutSubtreeIfNeeded()
      XCTAssertEqual(folder.isHidden, !project)
      XCTAssertEqual(folder.expanded, !collapsed)
      XCTAssertEqual(folder.frame.size, .init(width: 20, height: 20))
      let button = try XCTUnwrap(folder.superview as? NSButton)
      XCTAssertEqual(button.frame.size, .init(width: 26, height: 24))
      XCTAssertEqual(folder.frame.midX, button.bounds.midX)
      XCTAssertEqual(folder.frame.midY, button.bounds.midY)
      XCTAssertNil(folder.hitTest(.zero), "The artwork must not steal disclosure/drag input")
      let title = try XCTUnwrap(header.subviews.compactMap { $0 as? RadiusNativeTabLabel }.first)
      if let titleFrame { XCTAssertEqual(title.frame.minX, titleFrame.minX) }
      titleFrame = title.frame
      XCTAssertEqual(button.accessibilityLabel(), "\(state.toggleLabel): \(state.title)")
    } } }
    XCTAssertFalse(window.isVisible)
  }

  func testFilePickerWorkspaceRowsUseTheSameFolderButCommandsKeepTheirOwnIcons() {
    let workspace = RadiusNativeOmniboxSuggestion(id: "root", title: "Open /owned/project", type: "radius-command",
      actionId: "files.workspace", subaction: .init(id: "/owned/project", label: "Files"))
    XCTAssertEqual(RadiusNativeOmniboxRowPresentation(suggestion: workspace).icon, .projectFolder)
    let command = RadiusNativeOmniboxSuggestion(id: "files", title: "Open File Picker", type: "radius-command",
      actionId: "open-file-picker", subaction: .init(id: "files", label: "Files"))
    XCTAssertNotEqual(RadiusNativeOmniboxRowPresentation(suggestion: command).icon, .projectFolder)
  }

  func testFolderCentersStayFilledInLiveLayerBackedProjectRows() throws {
    let env = ProcessInfo.processInfo.environment
    guard let id = env["CODEX_VIRTUAL_DISPLAY_ID"].flatMap(UInt32.init),
      let directory = env["RADIUS_ICON_REVIEW_DIR"] else {
      throw XCTSkip("Requires an owned virtual-display window")
    }
    let screen = try XCTUnwrap(NSScreen.screens.first {
      ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == id
    })
    let expected = try CGRect(x: XCTUnwrap(Double(env["CODEX_VIRTUAL_DISPLAY_POINT_BOUNDS_X"] ?? "")),
      y: XCTUnwrap(Double(env["CODEX_VIRTUAL_DISPLAY_POINT_BOUNDS_Y"] ?? "")),
      width: XCTUnwrap(Double(env["CODEX_VIRTUAL_DISPLAY_POINT_BOUNDS_WIDTH"] ?? "")),
      height: XCTUnwrap(Double(env["CODEX_VIRTUAL_DISPLAY_POINT_BOUNDS_HEIGHT"] ?? "")))
    XCTAssertEqual(screen.frame, expected)
    guard screen.frame == expected, screen != NSScreen.screens.first else { return XCTFail("Display isolation failed") }
    let window = NSWindow(contentRect: CGRect(x: screen.frame.minX + 40, y: screen.frame.minY + 40,
      width: 320, height: 144), styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    guard screen.frame.contains(window.frame) else { return XCTFail("Window escaped the display lease") }
    let canvas = Canvas(frame: .init(x: 0, y: 0, width: 320, height: 144))
    window.contentView = canvas
    let headers = (0..<2).map { index in
      let header = RadiusNativeGroupHeaderView(rasterizer: RadiusNativeGroupFaviconRasterizer())
      header.frame = CGRect(x: 8, y: 20 + index * 54, width: 304, height: 34)
      canvas.addSubview(header)
      return header
    }
    window.orderFrontRegardless()
    NSApplication.shared.unhideWithoutActivation()
    for dark in [false, true] {
      canvas.dark = dark; canvas.needsDisplay = true
      window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
      for (index, header) in headers.enumerated() {
        header.apply(.init(group: .init(id: "owned-\(index)", name: index == 0 ? "Closed project" : "Open project",
          tabIds: [], projectId: "owned"), collapsed: index == 0, preview: .init()), dark: dark,
          rowFocused: false, dragging: false, draggingFromThisGroup: false,
          reducedMotion: true, appearance: .radiusDefaults)
      }
      canvas.layoutSubtreeIfNeeded(); window.displayIfNeeded()
      RunLoop.current.run(until: Date().addingTimeInterval(0.1))
      let path = URL(fileURLWithPath: directory).appendingPathComponent("live-folder-\(dark ? "dark" : "light").png")
      let capture = Process(); capture.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
      capture.arguments = ["-x", "-o", "-l", String(window.windowNumber), path.path]
      try capture.run(); capture.waitUntilExit()
      XCTAssertEqual(capture.terminationStatus, 0)
      let bitmap = try XCTUnwrap(NSBitmapImageRep(data: Data(contentsOf: path)))
      let scale = CGFloat(bitmap.pixelsWide) / canvas.bounds.width
      for header in headers {
        let folder = try XCTUnwrap(header.subviews.flatMap(\.subviews).compactMap { $0 as? RadiusNativeProjectFolderIconView }.first)
        let box = folder.convert(folder.bounds, to: canvas)
        // Sample inside the front panel, away from all strokes/highlights.
        let color = try XCTUnwrap(bitmap.colorAt(x: Int(box.midX * scale),
          y: Int((box.minY + box.height * 0.65) * scale))?.usingColorSpace(.sRGB))
        XCTAssertGreaterThan(color.blueComponent - color.redComponent, 0.25, "The folder body must be solid blue, not the row's background")
        XCTAssertGreaterThan(color.greenComponent, 0.55)
      }
    }
  }

  func testRenderRealFileFaviconsAlongsidePickerAndFolderSizes() throws {
    guard let directory = ProcessInfo.processInfo.environment["RADIUS_ICON_REVIEW_DIR"] else {
      throw XCTSkip("Opt-in local icon contact sheet")
    }
    struct Example: Decodable { let name: String; let light: String; let dark: String }
    let examples = try JSONDecoder().decode([Example].self,
      from: Data(contentsOf: URL(fileURLWithPath: directory).appendingPathComponent("tab-icons.json")))
    for dark in [false, true] {
      let canvas = Canvas(frame: .init(x: 0, y: 0, width: 720, height: 520)); canvas.dark = dark
      // Let AppKit give the layer-backed favicon views their real backing
      // scale. The window stays hidden; only this owned canvas is rasterized.
      let window = NSWindow(contentRect: canvas.frame, styleMask: [.borderless], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      window.contentView = canvas
      defer { window.close() }
      func label(_ text: String, x: CGFloat, y: CGFloat, size: CGFloat = 12) {
        let view = NSTextField(labelWithString: text)
        view.font = .systemFont(ofSize: size, weight: .medium)
        view.textColor = dark ? .white : .black
        view.frame = .init(x: x, y: y, width: 690 - x, height: 24)
        canvas.addSubview(view)
      }
      label("Radius · Files & Projects", x: 24, y: 18, size: 20)
      label("File tab 18pt / Picker 24pt — shared normalized language artwork", x: 24, y: 52)
      for (index, example) in examples.enumerated() {
        let x = 24 + CGFloat(index % 4) * 174, y = 96 + CGFloat(index / 4) * 49
        let image = try XCTUnwrap(NSImage(data: Data((dark ? example.dark : example.light).utf8)), example.name)
        XCTAssertFalse(image.isTemplate)
        let pixels = try raster(image, size: 18, scale: 2)
        XCTAssertGreaterThan(pixels.colorAt(x: 18, y: 18)?.alphaComponent ?? 0, 0.9)
        let favicon = RadiusNativeTabFaviconView(frame: .init(x: x, y: y + 3, width: 18, height: 18))
        favicon.image = image; favicon.imageScaling = .scaleProportionallyUpOrDown
        canvas.addSubview(favicon)
        let picker = RadiusNativeFileIconView(frame: .init(x: x + 27, y: y, width: 24, height: 24))
        picker.configure(.resolve(path: example.name), dark: dark, increasedContrast: false)
        canvas.addSubview(picker)
        label(example.name, x: x + 60, y: y + 3, size: 11)
      }
      label("Project folders · closed / open · 16, 18, 20, 24pt", x: 24, y: 355)
      for (index, side) in [16, 18, 20, 24].enumerated() {
        for expanded in [false, true] {
          let folder = RadiusNativeProjectFolderIconView(frame: .init(x: 24 + index * 94 + (expanded ? 34 : 0),
            y: 393, width: side, height: side))
          folder.expanded = expanded; canvas.addSubview(folder)
        }
      }
      let header = RadiusNativeGroupHeaderView(rasterizer: RadiusNativeGroupFaviconRasterizer())
      header.frame = .init(x: 20, y: 454, width: 310, height: 34)
      header.apply(.init(group: .init(id: "radius", name: "radius · project folder", tabIds: [], projectId: "radius"),
        collapsed: false, preview: .init()), dark: dark, rowFocused: false, dragging: false,
        draggingFromThisGroup: false, reducedMotion: true, appearance: .radiusDefaults)
      canvas.addSubview(header); canvas.layoutSubtreeIfNeeded()
      for scale in [1, 2] {
        let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 720 * scale,
          pixelsHigh: 520 * scale, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
          colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        bitmap.size = canvas.bounds.size
        canvas.cacheDisplay(in: canvas.bounds, to: bitmap)
        try XCTUnwrap(bitmap.representation(using: .png, properties: [:])).write(to:
          URL(fileURLWithPath: directory).appendingPathComponent("icons-\(dark ? "dark" : "light")@\(scale)x.png"))
      }
      XCTAssertFalse(window.isVisible)
    }
  }

  private func raster(_ image: NSImage, size: Int, scale: Int) throws -> NSBitmapImageRep {
    let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: size * scale,
      pixelsHigh: size * scale, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
      colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
    bitmap.size = .init(width: size, height: size)
    NSGraphicsContext.saveGraphicsState()
    defer { NSGraphicsContext.restoreGraphicsState() }
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
    image.draw(in: .init(x: 0, y: 0, width: size, height: size), from: .zero,
      operation: .copy, fraction: 1, respectFlipped: false, hints: nil)
    return bitmap
  }
}
