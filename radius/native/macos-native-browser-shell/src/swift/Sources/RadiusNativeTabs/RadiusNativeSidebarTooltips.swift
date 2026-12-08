import AppKit

/// Tab rows and split panes already present the interactive tab hover card.
/// Their accessibility button role must not opt them into a second tooltip.
protocol RadiusNativeTabHoverCardProviding: AnyObject {}

/// Apply the shared native tooltip to dynamically realized sidebar buttons.
@MainActor
enum RadiusNativeSidebarTooltips {
  private static let automatic = NSMapTable<NSView, NSString>.weakToStrongObjects()
  static func update(in roots: [NSView]) {
    // Retained Space pages can be children of the sidebar or borrowed by the
    // pager. Visit disjoint roots once, using their current native hierarchy.
    for (index, root) in roots.enumerated() {
      let covered = roots.enumerated().contains { otherIndex, other in
        root === other ? otherIndex < index : root.isDescendant(of: other)
      }
      if !covered { update(in: root) }
    }
  }

  static func update(in root: NSView) {
    let button = root as? NSButton
    let isButton = button != nil || root.accessibilityRole() == .button
    // Decorative descendants do not provide automatic tooltip text. Asking
    // for their unsupported AX label makes AppKit format an error per view
    // on every layout. Explicit tooltips still work on non-button views.
    let label = isButton ? (root.accessibilityLabel() ?? button?.title ?? "") : ""
    if label.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "new tab" {
      clear(in: root); return
    }
    if root is RadiusNativeTabHoverCardProviding {
      RadiusNativeTooltip.remove(from: root)
      automatic.removeObject(forKey: root)
    } else if let explicit = root.toolTip, !explicit.isEmpty {
      RadiusNativeTooltip.install(on: root, title: explicit)
      automatic.removeObject(forKey: root)
    } else if isButton, !label.isEmpty,
      RadiusNativeTooltip.content(for: root) == nil || automatic.object(forKey: root) != nil {
      RadiusNativeTooltip.install(on: root, title: label)
      automatic.setObject(label as NSString, forKey: root)
    }
    for child in root.subviews { update(in: child) }
  }
  private static func clear(in root: NSView) {
    RadiusNativeTooltip.remove(from: root)
    automatic.removeObject(forKey: root)
    for child in root.subviews { clear(in: child) }
  }
}
