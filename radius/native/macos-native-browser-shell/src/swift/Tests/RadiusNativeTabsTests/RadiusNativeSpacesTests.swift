import AppKit
import Testing
@testable import RadiusNativeTabs

@Suite("Profile Spaces")
struct RadiusNativeSpacesTests {
  @Test @MainActor func previewCannotReorderWithoutAPersistenceOwner() throws {
    let view = RadiusNativeSpacesView(frame: .init(x: 0, y: 0, width: 100, height: 32))
    let spaces = [RadiusNativeSpace(id: "a", name: "One", color: "#7788aa", active: true),
      RadiusNativeSpace(id: "b", name: "Two", color: "#7788aa", active: false)]
    view.update(spaces: spaces, dark: false); view.layoutSubtreeIfNeeded()
    let first = try #require((view.accessibilityChildren() ?? []).compactMap { $0 as? RadiusNativeSpaceButton }.first)
    #expect(!view.beginReorder(spaceId: "a", at: first.convert(.init(x: 4, y: 16), to: nil)))
    var selected: String?
    view.onSelect = { selected = $0 }
    first.performClick(nil)
    #expect(selected == "a")
  }

  @Test @MainActor func sidebarTooltipsFollowButtonsAndExcludeNewTab() {
    let root = NSView()
    let reload = NSButton(); reload.setAccessibilityLabel("Reload")
    let newTab = NSButton(); newTab.setAccessibilityLabel("New tab"); newTab.toolTip = "New tab"
    let custom = NSButton(); custom.setAccessibilityLabel("Settings"); custom.toolTip = "Settings (⌘,)"
    [reload, newTab, custom].forEach { root.addSubview($0) }
    RadiusNativeSidebarTooltips.update(in: root)
    #expect(reload.toolTip == nil && newTab.toolTip == nil && custom.toolTip == nil)
    #expect(RadiusNativeTooltip.content(for: reload)?.title == "Reload")
    #expect(RadiusNativeTooltip.content(for: newTab) == nil)
    #expect(RadiusNativeTooltip.content(for: custom)?.title == "Settings (⌘,)")
    reload.setAccessibilityLabel("Stop")
    RadiusNativeSidebarTooltips.update(in: root)
    #expect(RadiusNativeTooltip.content(for: reload)?.title == "Stop")
    let space = RadiusNativeSpaceButton(frame: .init(x: 0, y: 0, width: 28, height: 32))
    space.configure(.init(id: "work", name: "Work", color: "#123456", active: true, icon: "🌱", shortcut: "⌃2"), dark: false)
    #expect(space.toolTip == nil)
    #expect(RadiusNativeTooltip.content(for: space)?.title == "Work")
    #expect(RadiusNativeTooltip.content(for: space)?.shortcut == "⌃2")
    root.addSubview(space)
    RadiusNativeSidebarTooltips.update(in: root)
    #expect(RadiusNativeTooltip.content(for: space)?.shortcut == "⌃2")
  }

  @Test @MainActor func reorderKeepsPointerOffsetWidthAndSelectionAcrossEchoes() throws {
    let view = RadiusNativeSpacesView(frame: .init(x: 0, y: 0, width: 180, height: 32))
    let spaces = ["a", "b", "c"].map { RadiusNativeSpace(id: $0, name: $0, color: "#7788aa", active: $0 == "a", icon: "🧪") }
    var commits: [[String]] = []; var selections: [String] = []
    view.onReorder = { commits.append($0) }; view.onSelect = { selections.append($0) }
    view.update(spaces: spaces, dark: false); view.layoutSubtreeIfNeeded()
    let buttons = (view.accessibilityChildren() ?? []).compactMap { $0 as? RadiusNativeSpaceButton }
    let dragged = try #require(buttons.first { $0.space?.id == "b" })
    let original = dragged.frame
    let down = dragged.convert(.init(x: 5, y: 16), to: nil)
    #expect(view.beginReorder(spaceId: "b", at: down))
    let moved = NSPoint(x: down.x+23, y: down.y)
    view.updateReorder(at: moved)
    #expect(dragged.frame.width == original.width && dragged.frame.minX == original.minX+23)
    view.update(spaces: spaces, dark: false); view.needsLayout = true; view.layoutSubtreeIfNeeded()
    #expect(dragged.frame.minX == original.minX+23 && dragged.frame.width == original.width)
    #expect(buttons.first { $0.space?.active == true }?.space?.id == "a")
    view.finishReorder(cancelled: false)
    #expect(commits == [["a", "c", "b"]] && selections.isEmpty)
    view.update(spaces: spaces, dark: false); view.layoutSubtreeIfNeeded()
    #expect((view.accessibilityChildren() ?? []).compactMap { ($0 as? RadiusNativeSpaceButton)?.space?.id } == ["a", "c", "b"])
    view.completeReorder(accepted: false); view.layoutSubtreeIfNeeded()
    #expect((view.accessibilityChildren() ?? []).compactMap { ($0 as? RadiusNativeSpaceButton)?.space?.id } == ["a", "b", "c"])
    #expect(view.beginReorder(spaceId: "b", at: down))
    view.updateReorder(at: moved); view.finishReorder(cancelled: true)
    #expect(commits.count == 1 && selections.isEmpty)
  }

  @Test @MainActor func reorderCancelsOnMembershipOrWidthChanges() throws {
    let view = RadiusNativeSpacesView(frame: .init(x: 0, y: 0, width: 72, height: 32))
    let spaces = (0..<8).map { RadiusNativeSpace(id: "s\($0)", name: "Space", color: "#7788aa", active: $0 == 0) }
    var commits = 0; view.onReorder = { _ in commits += 1 }
    view.update(spaces: spaces, dark: false); view.layoutSubtreeIfNeeded()
    let dragged = try #require((view.accessibilityChildren() ?? []).compactMap { $0 as? RadiusNativeSpaceButton }.first)
    let down = dragged.convert(.init(x: 4, y: 16), to: nil)
    #expect(view.beginReorder(spaceId: "s0", at: down))
    view.updateReorder(at: .init(x: down.x+20, y: down.y))
    #expect(dragged.frame.width == 12)
    view.update(spaces: Array(spaces.dropLast()), dark: false); view.layoutSubtreeIfNeeded()
    view.finishReorder(cancelled: false); #expect(commits == 0)
    #expect(view.beginReorder(spaceId: "s0", at: down))
    view.updateReorder(at: .init(x: down.x+20, y: down.y))
    view.frame.size.width = 140; view.needsLayout = true; view.layoutSubtreeIfNeeded()
    view.finishReorder(cancelled: false); #expect(commits == 0)
  }

  @Test @MainActor func heldDragSurvivesStateEchoPendingFeedbackAndFooterLayout() throws {
    for dark in [false, true] {
      let view = RadiusNativeSpacesView(frame: .init(x: 0, y: 0, width: 100, height: 32))
      let spaces = [RadiusNativeSpace(id: "a", name: "Current", color: "#7AAEF2", active: true),
        RadiusNativeSpace(id: "b", name: "Next", color: "#e25680", active: false),
        RadiusNativeSpace(id: "c", name: "Other", color: "#67c486", active: false)]
      view.update(spaces: spaces, dark: dark); view.layoutSubtreeIfNeeded()
      let buttons = (view.accessibilityChildren() ?? []).compactMap { $0 as? RadiusNativeSpaceButton }
      let frames = buttons.map(\.frame)
      let restingColors = buttons.map { $0.dot.backgroundColor }
      view.setSelectionPresentation(["a": 0.5, "b": 0.5])
      let heldColors = buttons.map { $0.dot.backgroundColor }
      #expect(buttons.map { $0.dot.frame.width } == [7, 7, 6])
      #expect(heldColors[0] != restingColors[0] && heldColors[1] != restingColors[1])
      #expect(heldColors[2] == restingColors[2])
      view.pendingSpaceID = "b"
      view.update(spaces: spaces, dark: dark); view.layoutSubtreeIfNeeded()
      #expect(buttons.map { $0.dot.frame.width } == [7, 7, 6])
      #expect(buttons.map { $0.dot.backgroundColor } == heldColors)
      #expect(buttons[1].dot.borderWidth == 0, "Pending acknowledgement cannot interrupt the held fade")
      #expect(buttons[0].isAccessibilitySelected() && !buttons[1].isAccessibilitySelected())
      #expect(buttons.map(\.frame) == frames)
      view.setSelectionPresentation(nil)
      #expect(buttons.map { $0.dot.frame.width } == [8, 6, 6])
      #expect(buttons[1].dot.borderWidth == 1.5, "Ordinary pending feedback remains available outside a drag")
      view.pendingSpaceID = nil; view.layoutSubtreeIfNeeded()
      #expect(buttons.map { $0.dot.backgroundColor } == restingColors)
    }
  }

  @Test @MainActor func iconSwipeFramesIgnorePendingOutlineAndLateAcknowledgement() throws {
    func pixels(_ button: RadiusNativeSpaceButton) throws -> Data {
      let image = NSImage(size: .init(width: 32, height: 32))
      image.lockFocus()
      button.drawIcon(in: .init(x: 0, y: 0, width: 32, height: 32))
      image.unlockFocus()
      return try #require(image.tiffRepresentation)
    }
    for dark in [false, true] {
      for icon in ["🧪", "symbol:leaf"] {
        let button = RadiusNativeSpaceButton(frame: .init(x: 0, y: 0, width: 32, height: 32))
        let destination = RadiusNativeSpace(id: "b", name: "Next", color: "#e25680", active: false, icon: icon)
        for weight: CGFloat in [0, 0.25, 0.5, 0.75, 1] {
          button.configure(destination, dark: dark)
          button.setSelectionWeight(weight)
          let expected = try pixels(button)
          button.configure(destination, dark: dark, pending: true)
          #expect(try pixels(button) == expected, "Pending release cannot change the icon's swipe frame")
          #expect(button.dot.borderWidth == 0)
        }
        let committed = RadiusNativeSpace(id: "b", name: "Next", color: "#e25680", active: true, icon: icon)
        button.configure(committed, dark: dark, pending: true)
        button.setSelectionWeight(nil)
        let awaitingAcknowledgement = try pixels(button)
        #expect(button.dot.borderWidth == 0)
        button.configure(committed, dark: dark)
        #expect(try pixels(button) == awaitingAcknowledgement, "Late acknowledgement cannot flash an outline")
        button.configure(destination, dark: dark, pending: true)
        #expect(button.dot.borderWidth == 1.5, "Ordinary pending selection still has feedback")
      }
    }
  }

  @Test @MainActor func crowdedIconsCollapseToDotsAndRevealWithoutReflow() {
    let view = RadiusNativeSpacesView(frame: .init(x: 0, y: 0, width: 72, height: 32))
    let spaces = (0..<8).map { RadiusNativeSpace(id: "s\($0)", name: "Space \($0)",
      color: "#7788aa", active: $0 == 0, icon: $0 == 0 ? "🧪" : "symbol:leaf") }
    view.update(spaces: spaces, dark: false); view.layoutSubtreeIfNeeded()
    let buttons = (view.accessibilityChildren() ?? []).compactMap { $0 as? RadiusNativeSpaceButton }
    #expect(buttons.count == 8)
    #expect(buttons.allSatisfy { $0.frame.width == 12 && !$0.dot.isHidden && $0.compactIcon })
    let frames = buttons.map(\.frame)
    let updated = spaces.map { RadiusNativeSpace(id: $0.id, name: $0.name,
      color: "#CC4466", active: $0.active, icon: $0.icon) }
    view.update(spaces: updated, dark: true); view.layoutSubtreeIfNeeded()
    #expect(buttons.map(\.frame) == frames)
    #expect(buttons.allSatisfy { !$0.dot.isHidden })
    #expect(buttons[0].becomeFirstResponder())
    #expect(buttons[0].revealsCompactIcon)
    #expect(buttons.map(\.frame) == frames, "Revealing artwork cannot shift hit targets")
    #expect(buttons[0].resignFirstResponder())
    #expect(!buttons[0].revealsCompactIcon)
    view.frame.size.width = 240; view.layoutSubtreeIfNeeded()
    #expect(buttons.allSatisfy { $0.frame.width == 28 && $0.dot.isHidden && !$0.compactIcon })
  }

  @Test @MainActor func pendingSpaceGivesImmediateFeedbackWithoutLyingAboutSelection() {
    let view = RadiusNativeSpacesView(frame: .init(x: 0, y: 0, width: 100, height: 32))
    let spaces = [RadiusNativeSpace(id: "a", name: "Current", color: "#7788aa", active: true),
      RadiusNativeSpace(id: "b", name: "Next", color: "#7788aa", active: false)]
    view.update(spaces: spaces, dark: false); view.layoutSubtreeIfNeeded()
    let buttons = (view.accessibilityChildren() ?? []).compactMap { $0 as? RadiusNativeSpaceButton }
    view.pendingSpaceID = "b"; view.layoutSubtreeIfNeeded()
    #expect(buttons[0].isAccessibilitySelected())
    #expect(!buttons[1].isAccessibilitySelected())
    #expect(buttons[1].dot.borderWidth == 1.5)
    #expect(RadiusNativeTooltip.content(for: buttons[1])?.title == "Next")
    let frames = buttons.map(\.frame)
    view.update(spaces: spaces, dark: false); view.layoutSubtreeIfNeeded()
    #expect(buttons.map(\.frame) == frames)
    #expect(buttons[1].dot.borderWidth == 1.5, "An unchanged state echo preserves pending feedback")
    view.pendingSpaceID = nil; view.layoutSubtreeIfNeeded()
    #expect(buttons[1].dot.borderWidth == 0)
    #expect(RadiusNativeTooltip.content(for: buttons[1])?.title == "Next")
  }
  @Test func oneStableDotPerSavedSpaceWithoutACreationDot() {
    for count in [0, 1, 2, 3, 4, 20, 100] {
      #expect(RadiusNativeSpacesLayout.dotCount(count) == count)
    }
  }

  @Test func identityAndProtocolRoundTrip() throws {
    let spaces = [RadiusNativeSpace(id: "work", name: "Work", color: "#7788aa", active: true)]
    let state = RadiusNativeBrowserShellState(shellId: "spaces", spaces: spaces)
    let decoded = try JSONDecoder().decode(RadiusNativeBrowserShellState.self, from: JSONEncoder().encode(state))
    #expect(decoded.spaces == spaces)
    let normalized = RadiusNativeSpace.normalized(spaces + spaces + [.init(id: "", name: "", color: "", active: false)])
    #expect(normalized == spaces)
    #expect(RadiusNativeShellIntent.selectSpace(spaceId: "work").targetTabId == nil)
  }

  @Test @MainActor func nativeDotsDispatchAndStayInsideTheirLane() {
    let view = RadiusNativeSpacesView(frame: CGRect(x: 0, y: 0, width: 86, height: 32))
    let spaces = (0..<5).map { RadiusNativeSpace(id: "s\($0)", name: "Space \($0)", color: "#7788aa", active: $0 == 2) }
    var selected: String?
    var managed = 0
    view.onSelect = { selected = $0 }
    var contextSpace: String?
    view.onContextMenu = { id, _ in managed += 1; contextSpace = id }
    view.update(spaces: spaces, dark: true)
    view.layoutSubtreeIfNeeded()
    let buttons = (view.accessibilityChildren() ?? []).compactMap { $0 as? RadiusNativeSpaceButton }
    #expect(buttons.count == 5)
    for button in buttons {
      #expect(button.superview!.bounds.contains(button.frame))
      #expect(button.frame.height == 32 && abs(button.frame.width - 86 / 5) < 0.001)
      #expect(view.bounds.contains(button.convert(button.bounds, to: view)))
      #expect(button.accessibilityLabel() == button.space?.name)
    }
    buttons.first(where: { $0.space?.id == "s3" })?.performClick(nil)
    #expect(selected == "s3")
    let active = buttons.first(where: { $0.space?.active == true })!
    active.performClick(nil)
    #expect(selected == "s2")
    #expect(managed == 0)
    #expect(view.menuAnchorView === active)
    #expect(active.accessibilityPerformShowMenu())
    #expect(managed == 1 && contextSpace == "s2")
    let inactive = buttons.first(where: { $0.space?.id == "s1" })!
    #expect(inactive.accessibilityPerformShowMenu())
    #expect(contextSpace == "s1" && selected == "s2")
    view.update(spaces: Array(spaces.prefix(1)), dark: false)
    view.layoutSubtreeIfNeeded()
    #expect(!view.isHidden)
    #expect((view.accessibilityChildren() ?? []).count == 1)
  }

  @Test @MainActor func symmetricFooterAndUniformDotSpacing() {
    for width: CGFloat in [180, 220, 260, 320, 600] {
      let footer = RadiusNativeSpacesLayout.footer(width: width, height: 700, addSpaceVisible: true)
      #expect(footer.spaces.midX == width / 2)
      #expect(footer.addSpace.width == footer.addSpace.height)
      #expect(width - footer.addSpace.maxX == 700 - footer.addSpace.maxY)
      #expect(width - footer.addSpace.maxX == RadiusNativeSpacesLayout.edgeInset)
      #expect(footer.spaces.maxX == footer.addSpace.minX)
      #expect(footer.addSpace.midY == footer.spaces.midY)
      #expect(700 - footer.spaces.maxY == 8)
      for count in [1, 2, 3, 7, 17, 40, 100] {
        let view = RadiusNativeSpacesView(frame: footer.spaces)
        view.update(spaces: (0..<count).map {
          .init(id: "s\($0)", name: "Space \($0)", color: "#7788aa", active: $0 == 0)
        }, dark: false)
        view.layoutSubtreeIfNeeded()
        let buttons = (view.accessibilityChildren() ?? []).compactMap { $0 as? RadiusNativeSpaceButton }.sorted { $0.frame.minX < $1.frame.minX }
        #expect(buttons.count == RadiusNativeSpacesLayout.dotCount(count))
        #expect(!view.isHidden)
        let pitch = min(28, max(12, view.bounds.width / CGFloat(count)))
        #expect(abs((buttons.first!.frame.midX + buttons.last!.frame.midX) / 2
          - max(view.bounds.width, CGFloat(count) * pitch) / 2) < 0.001)
        for pair in zip(buttons, buttons.dropFirst()) {
          #expect(abs(pair.1.frame.midX - pair.0.frame.midX - pitch) < 0.001)
          #expect(abs(pair.0.frame.maxX - pair.1.frame.minX) < 0.001)
        }
      }
    }
  }

  @Test func densityCompressesContinuouslyBeforeOverflow() {
    let roomy = RadiusNativeSpacesLayout.density(count: 5, availableWidth: 240)
    #expect(roomy.targetWidth == 28 && roomy.dotDiameter == 6)
    let intermediate = RadiusNativeSpacesLayout.density(count: 16, availableWidth: 240)
    #expect(intermediate.targetWidth == 15 && intermediate.dotDiameter == 4.375)
    let compact = RadiusNativeSpacesLayout.density(count: 20, availableWidth: 240)
    #expect(compact.targetWidth == 12 && compact.dotDiameter == 4)
    for count in [21, 40, 100] {
      let overflow = RadiusNativeSpacesLayout.density(count: count, availableWidth: 240)
      #expect(overflow.targetWidth == 12 && overflow.dotDiameter == 4)
    }
    for width: CGFloat in [0, 28, 100, 230, 520] {
      var previous = RadiusNativeSpacesLayout.density(count: 0, availableWidth: width)
      for count in 1...100 {
        let next = RadiusNativeSpacesLayout.density(count: count, availableWidth: width)
        #expect(next.targetWidth <= previous.targetWidth && next.dotDiameter <= previous.dotDiameter)
        #expect(next.targetWidth >= 12 && next.dotDiameter >= 4)
        previous = next
      }
    }
  }

  @Test @MainActor func addingRemovingAndResizingSpacesRecomputesDensity() throws {
    let view = RadiusNativeSpacesView(frame: .init(x: 0, y: 0, width: 240, height: 32))
    let values = (0..<20).map { RadiusNativeSpace(id: "s\($0)", name: "Space \($0)", color: "#7788aa", active: $0 == 0) }
    var original: RadiusNativeSpaceButton?
    for count in [5, 10, 16, 20, 16, 5] {
      view.update(spaces: Array(values.prefix(count)), dark: false)
      view.layoutSubtreeIfNeeded()
      let buttons = (view.accessibilityChildren() ?? []).compactMap { $0 as? RadiusNativeSpaceButton }
      let first = try #require(buttons.first)
      if let original { #expect(first === original) } else { original = first }
      let pitch = min(28, 240 / CGFloat(count))
      let diameter = 4 + (pitch - 12) / 8
      #expect(first.dot.frame.width == 8, "The selected Space remains a visible landmark")
      for button in buttons.dropFirst() {
        #expect(abs(button.frame.width - pitch) < 0.001)
        #expect(abs(button.dot.frame.width - diameter) < 0.001)
        #expect(button.frame.height == 32)
      }
      #expect(buttons.allSatisfy { view.bounds.contains($0.convert($0.bounds, to: view)) })
    }
    view.update(spaces: values, dark: true)
    for width: CGFloat in [480, 240, 300, 480] {
      view.setFrameSize(.init(width: width, height: 32)); view.layoutSubtreeIfNeeded()
      let buttons = (view.accessibilityChildren() ?? []).compactMap { $0 as? RadiusNativeSpaceButton }
      #expect(abs(buttons[1].frame.width - width / 20) < 0.001)
      #expect(abs(buttons[1].dot.frame.width - (4 + (width / 20 - 12) / 8)) < 0.001)
    }
  }

  @Test @MainActor func compactDotsPreserveSwipeFeedbackAndOverflowScrollPosition() throws {
    let view = RadiusNativeSpacesView(frame: .init(x: 0, y: 0, width: 240, height: 32))
    let values = (0..<40).map { RadiusNativeSpace(id: "s\($0)", name: "Space \($0)", color: "#7788aa", active: $0 == 0) }
    view.update(spaces: values, dark: false); view.layoutSubtreeIfNeeded()
    let scroll = try #require(view.subviews.first as? NSScrollView)
    scroll.contentView.scroll(to: .init(x: 72, y: 0))
    let buttons = (view.accessibilityChildren() ?? []).compactMap { $0 as? RadiusNativeSpaceButton }
    let frames = buttons.map(\.frame)
    view.setSelectionPresentation(["s0": 0.5, "s1": 0.5])
    #expect(buttons[0].dot.frame.width == 6 && buttons[1].dot.frame.width == 6)
    #expect(buttons[2].dot.frame.width == 4)
    view.pendingSpaceID = "s1"; view.layoutSubtreeIfNeeded()
    #expect(buttons[1].dot.borderWidth == 0)
    #expect(buttons.map(\.frame) == frames)
    #expect(scroll.contentView.bounds.minX == 72)
    view.setSelectionPresentation(nil)
    #expect(buttons[0].dot.frame.width == 8 && buttons[1].dot.frame.width == 4)
    view.update(spaces: values.map { .init(id: $0.id, name: $0.name, color: $0.color, active: $0.id == "s39") }, dark: false)
    view.layoutSubtreeIfNeeded()
    #expect(scroll.contentView.bounds.minX == 72, "Selection must not move the user's manually scrolled strip")
    view.update(spaces: Array(values.prefix(20)), dark: false); view.layoutSubtreeIfNeeded()
    #expect(scroll.contentView.bounds.minX == 0, "Deletion clamps overflow when all Spaces fit again")
  }

  @Test @MainActor func renderDensityExamples() throws {
    guard let directory = ProcessInfo.processInfo.environment["RADIUS_SPACE_DENSITY_IMAGES"] else { return }
    try FileManager.default.createDirectory(atPath: directory, withIntermediateDirectories: true)
    for dark in [false, true] {
      let window = NSWindow(contentRect: .init(x: -12000, y: -12000, width: 360, height: 340),
        styleMask: [.borderless], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      defer { window.close() }
      let canvas = try #require(window.contentView)
      canvas.wantsLayer = true
      canvas.layer?.backgroundColor = NSColor(calibratedWhite: dark ? 0.14 : 0.94, alpha: 1).cgColor
      canvas.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
      for (row, count) in [3, 8, 12, 17, 20].enumerated() {
        let y = CGFloat(4 - row) * 64 + 10
        let label = NSTextField(labelWithString: "\(count) Spaces")
        label.textColor = dark ? .white : .black
        label.frame = .init(x: 28, y: y + 36, width: 200, height: 20)
        canvas.addSubview(label)
        let view = RadiusNativeSpacesView(frame: .init(x: 60, y: y, width: 240, height: 32))
        canvas.addSubview(view)
        view.update(spaces: (0..<count).map {
          .init(id: "s\($0)", name: "Space \($0)", color: "#7AAEF2", active: $0 == 1)
        }, dark: dark)
        let plus = RadiusNativeAddSpaceButton(frame: .init(x: 300, y: y, width: 32, height: 32))
        plus.update(dark: dark, creatingSpace: false, accent: .controlAccentColor, enabled: true)
        canvas.addSubview(plus)
      }
      canvas.layoutSubtreeIfNeeded(); canvas.displayIfNeeded()
      let bitmap = try #require(canvas.bitmapImageRepForCachingDisplay(in: canvas.bounds))
      canvas.cacheDisplay(in: canvas.bounds, to: bitmap)
      try #require(bitmap.representation(using: .png, properties: [:])).write(to:
        URL(fileURLWithPath: directory).appendingPathComponent(dark ? "density-dark.png" : "density-light.png"))
      #expect(!window.isVisible, "Render the real AppKit controls without showing a window on the user's display")
    }
  }

  @Test func footerKeepsIndependentUpdateDownloadAndAddSpaceSlots() {
    for width: CGFloat in [180, 220, 260, 320, 600] {
      for update in [false, true] {
        for downloads in [false, true] {
          let footer = RadiusNativeSpacesLayout.footer(width: width, height: 700,
            addSpaceVisible: true, updateVisible: update, downloadsVisible: downloads)
          #expect(footer.addSpace == CGRect(x: width - 40, y: 660, width: 32, height: 32))
          #expect(footer.spaces.midX == width / 2)
          #expect(footer.spaces.width >= RadiusNativeSpacesLayout.targetWidth)
          let controls = [footer.addSpace, footer.spaces]
            + (update ? [footer.update] : []) + (downloads ? [footer.downloads] : [])
          for (index, frame) in controls.enumerated() {
            #expect(CGRect(x: 0, y: 0, width: width, height: 700).contains(frame))
            for other in controls.dropFirst(index + 1) { #expect(!frame.intersects(other)) }
          }
          if update { #expect(footer.update.minX == 8) }
          if downloads {
            #expect(footer.downloads.width == RadiusNativeSpacesLayout.utilityWidth)
            #expect(footer.addSpace.minX - footer.downloads.maxX == RadiusNativeSpacesLayout.utilityGap)
            #expect(footer.downloads.midY == footer.addSpace.midY)
          } else { #expect(footer.downloads.width == 0) }
        }
      }
    }
  }

  @Test @MainActor func switchingNeverChangesDotIdentitiesOrPositions() {
    for count in [2, 3, 4, 8, 100] {
      let view = RadiusNativeSpacesView(frame: .init(x: 0, y: 0, width: 88, height: 32))
      let values = (0..<count).map { RadiusNativeSpace(id: "s\($0)", name: "Space \($0)", color: "#7788aa", active: $0 == 0) }
      view.update(spaces: values, dark: false); view.layoutSubtreeIfNeeded()
      let initial = (view.accessibilityChildren() ?? []).compactMap { $0 as? RadiusNativeSpaceButton }
      let frames = initial.map(\.frame)
      for selected in 0..<count {
        view.update(spaces: values.map { .init(id: $0.id, name: $0.name, color: $0.color, active: $0.id == "s\(selected)") }, dark: false)
        view.layoutSubtreeIfNeeded()
        let current = (view.accessibilityChildren() ?? []).compactMap { $0 as? RadiusNativeSpaceButton }
        #expect(current.count == count)
        #expect(current.map(\.frame) == frames)
        #expect(zip(initial, current).allSatisfy { $0 === $1 })
        #expect(current.filter { $0.isAccessibilitySelected() }.count == 1)
      }
    }
  }

  @Test @MainActor func hoverBackgroundPreservesDotGeometryAndClearsOnExit() throws {
    let window = NSWindow(contentRect: .init(x: -12000, y: -12000, width: 100, height: 100),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    for dark in [false, true] {
      for selected in [false, true] {
        let button = RadiusNativeSpaceButton(frame: .init(x: 0, y: 0, width: 24, height: 32))
        window.contentView?.addSubview(button)
        defer { button.removeFromSuperview() }
        button.configure(.init(id: "work", name: "Work", color: "#7AAEF2", active: selected), dark: dark)
        button.layoutSubtreeIfNeeded()
        let restingFill = try #require(button.dot.backgroundColor)
        let before = try #require(NSColor(cgColor: restingFill)?.usingColorSpace(.deviceRGB))
        let frame = button.dot.frame
        #expect(frame.width == (selected ? 8 : 6))
        #expect(frame.midX == 12 && frame.midY == 16)
        #expect(button.focusRingType == .none)
        #expect(button.dot.borderWidth == 0 && button.layer?.borderWidth == 0)
        #expect(button.layer?.sublayers?.count == 1)
        #expect(button.interactionBackgroundColor.alphaComponent == 0)
        let event = try #require(NSEvent.enterExitEvent(with: .mouseEntered, location: .zero, modifierFlags: [],
          timestamp: 0, windowNumber: 0, context: nil, eventNumber: 0, trackingNumber: 0, userData: nil))
        button.mouseEntered(with: event)
        let hoveredFill = try #require(button.dot.backgroundColor)
        let hovered = try #require(NSColor(cgColor: hoveredFill)?.usingColorSpace(.deviceRGB))
        #expect(hovered.redComponent < before.redComponent)
        #expect(hovered.greenComponent < before.greenComponent)
        #expect(hovered.blueComponent < before.blueComponent)
        #expect(button.dot.frame == frame)
        #expect(button.interactionBackgroundColor.alphaComponent == (dark ? 0.08 : 0.06))
        #expect(button.dot.borderWidth == 0 && button.layer?.borderWidth == 0)
        button.mouseExited(with: event)
        #expect(button.interactionBackgroundColor.alphaComponent == 0)
        #expect(button.dot.backgroundColor == restingFill)
        if !selected {
          // Changing an inactive Space's theme must not color its dot.
          let original = button.dot.backgroundColor
          button.configure(.init(id: "work", name: "Work", color: "#e25680", active: false), dark: dark)
          #expect(button.dot.backgroundColor == original)
        }
      }
    }
  }
}
