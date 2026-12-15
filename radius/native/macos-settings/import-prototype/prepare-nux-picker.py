#!/usr/bin/env python3
"""Extract unchanged host-independent declarations for the real native picker."""
from pathlib import Path
import json
import re
import sys

root = Path(__file__).resolve().parents[2] / "macos-native-browser-shell/src/swift/Sources/RadiusNativeTabs"
output = Path(sys.argv[1])
def declaration(file, start, end=None):
    source = (root / file).read_text()
    if source.count(start) != 1 or (end is not None and source.count(end) != 1):
        raise SystemExit(f"Native picker extraction boundary changed: {file}")
    return start + source.split(start, 1)[1].split(end, 1)[0] if end else start + source.split(start, 1)[1]
geometry = declaration("RadiusNativeBrowserGeometry.swift", "public struct RadiusNativeBrowserGeometryRect:", "public struct RadiusNativeBrowserGeometryLayout:")
sidebar_metrics = declaration("RadiusNativeSidebarBrowserGeometry.swift", "enum RadiusNativeSidebarBrowserGeometry {", "  static func address(")
search = declaration("RadiusNativeSidebarBrowserGeometry.swift", "  static func searchAnchor(in bounds: CGRect)")
split_models = declaration("RadiusTabModels.swift", "public enum RadiusNativeSplitAxis:", "public struct RadiusNativeAddressBarPresentation:")
split_pane = declaration("RadiusNativeBrowserGeometry.swift", "public struct RadiusNativeSplitPaneGeometry:", "public struct RadiusNativeBrowserSplitViewportGeometry:")
split_geometry = declaration("RadiusNativeBrowserGeometry.swift", "public struct RadiusNativeSplitDividerGeometry:")
chrome_constants = declaration("RadiusNativeBrowserGeometry.swift", "public enum RadiusNativeBrowserGeometryEngine {", "  public static func layout(\n    windowContentBounds:") + "}\n"
split_chrome = declaration("RadiusNativeBrowserGeometry.swift", "public enum RadiusNativeSplitPaneChromeGeometry {", "/// Produces the complete AppKit-authored Chromium viewport set")
drag_type = declaration("RadiusNativeSidebarWindowDrag.swift", "enum RadiusNativeSidebarWindowDrag {", "  /// Called only by one of the explicit background receivers below.") + "}\n"
segments = declaration("RadiusTabLayout.swift", "public enum RadiusTabPresentationKind:", "private struct RadiusTabSlotLeafDescriptor")
favicon = declaration("RadiusNativeBrowserShellController.swift", "private func radiusImage(fromDataURI", "private final class RadiusNativeShellRootView:")
segment_view = declaration("RadiusNativeBrowserShellController.swift", "private final class RadiusNativeSplitSegmentView:", "final class RadiusNativeTabRowView:")
# Only visibility changes; the actual split segment renderer is unchanged.
segment_view = segment_view.replace("private final class RadiusNativeSplitSegmentView:", "final class RadiusNativeSplitSegmentView:", 1)
hover_card_marker = declaration("RadiusNativeSidebarTooltips.swift", "protocol RadiusNativeTabHoverCardProviding:", "/// Apply the shared native tooltip")
pointer = declaration("RadiusPointerDragGesture.swift", "public struct RadiusPointerDragGesture:", "class RadiusNativeInteractiveView:")
policy = declaration("RadiusTabInteraction.swift", "public struct RadiusTabInteractionPolicy:", "/// Pure pointer interpretation")
shortcut = declaration("RadiusNativeTabShortcutHints.swift", "final class RadiusNativeTabShortcutHintView:")
driver = declaration("RadiusDragAutoscrollController.swift", "@MainActor\nfinal class RadiusNativeDisplayDriver:")
projects_header = declaration("RadiusNativeBrowserShellController.swift", "final class RadiusNativeProjectsToggleCell:", "private final class RadiusNativeSidebarChromeRowView:")
projects_header = projects_header.replace("private final class RadiusNativeProjectsHeaderView:", "final class RadiusNativeProjectsHeaderView:", 1)
# Standalone host has no tooltip overlay controller. Same AppKit tooltip title.
projects_header = projects_header.replace("RadiusNativeTooltip.install", "RadiusImportNavigationTooltip.install")
card_paint = declaration("RadiusNativeBrowserCardChrome.swift", "struct RadiusNativeBrowserCardTheme:", "/// Presentation only. Existing AppKit geometry")
card_path = declaration("RadiusNativeBrowserCardChrome.swift", "enum RadiusNativeBrowserCardPath {", "/// A successful native viewport receipt")
card_factory = declaration("RadiusNativeBrowserCardChrome.swift", "  private static func card(key:", "  /// The native bridge rounds shared edges")
card_factory = card_factory.replace("private static func card", "static func card", 1)
card_layers = declaration("RadiusNativeBrowserCardChromeView.swift", "@MainActor\nprivate final class RadiusNativeBrowserCardLayerGroup")
card_layers = card_layers.replace("private final class RadiusNativeBrowserCardLayerGroup", "final class RadiusNativeBrowserCardLayerGroup", 1)
corners = declaration("RadiusNativePageCorners.swift", "enum RadiusNativePageCorners {", "  static func viewport(") + "}\n"
output.write_text("// Generated from production sources; renderers and geometry unchanged.\nimport AppKit\nimport QuartzCore\nimport CoreVideo\n" +
    geometry + sidebar_metrics + search +
    split_models + split_pane + split_geometry + chrome_constants + split_chrome + drag_type +
    segments + favicon + pointer + policy + shortcut + driver + hover_card_marker + segment_view + projects_header +
    card_paint + card_path + "enum RadiusNativeBrowserCardChromePlan {\n" + card_factory + "}\n" + card_layers + corners)

# Fixture payloads follow the same production catalog, not lookalike rows. Fail
# closed when source contracts change. No renderer code or command is executed.
radius = Path(__file__).resolve().parents[3]
shortcuts = (radius / "src/shared/shortcuts/contracts.ts").read_text()
project = re.search(r"id: 'chat\.attach-project',\s*accelerator: 'CommandOrControl\+O',\s*label: '([^']+)'", shortcuts)
defaults = (radius / "src/shared/navigation/omnibox/default-actions.ts").read_text()
rows = re.findall(r"row\('([^']+)', '([^']+)'\)", defaults)
if not project or [row[0] for row in rows] != ["new-chat-in-group", "new-terminal-in-group", "new-terminal", "new-chat", "contact-team"]:
    raise SystemExit("Production project/default-action contract changed; update tutorial adapter.")
def swift(value):
    return json.dumps(value, ensure_ascii=False)
fixture = "\n// Labels/order extracted from the production action catalog.\nenum RadiusNuxProductionPickerData {\n"
fixture += f"  static let projectTitle = {swift(project[1])}\n"
fixture += "  static func projectAction(prompt: String) -> RadiusNativeOmniboxSuggestion {\n"
fixture += '    .init(id: prompt + ":command:chat.attach-project", title: projectTitle, url: "", type: "radius-command", affordance: "⌘O", allowedToBeDefaultMatch: true, actionId: "chat.attach-project")\n  }\n'
fixture += "  static func groupActions(prompt: String, grouped: Bool = true) -> [RadiusNativeOmniboxSuggestion] {\n    let rows: [RadiusNativeOmniboxSuggestion] = [\n"
# Preserve production order, labels, identities and group-dependent visibility.
for action, title in rows:
    affordance = ', affordance: "Hold ⌘ to split"' if action != "contact-team" else ""
    fixture += f'    .init(id: prompt + ":action:{action}", title: {swift(title)}, paletteAction: "{action}", url: "", type: "radius-action"{affordance}, allowedToBeDefaultMatch: true),\n'
fixture += '  ]\n    return grouped ? rows : rows.filter { !($0.paletteAction ?? "").hasSuffix("-in-group") }\n  }\n'
fixture += "  static func commandActions(prompt: String) -> [RadiusNativeOmniboxSuggestion] { [\n"
fixture += "    projectAction(prompt: prompt),\n"
for command in ["terminal.new", "chat.new", "help.contact"]:
    match = re.search(r"id: '" + re.escape(command) + r"', label: '([^']+)'", shortcuts)
    if not match:
        raise SystemExit("Production command changed: " + command)
    fixture += f'    .init(id: prompt + ":command:{command}", title: {swift(match[1])}, url: "", type: "radius-command", allowedToBeDefaultMatch: true, actionId: "{command}"),\n'
fixture += "  ] }\n}\n"
with output.open("a") as generated:
    generated.write(fixture)
