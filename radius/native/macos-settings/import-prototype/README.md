# Native import prototype

## Reuse in onboarding

The production NUX embeds this same `RadiusImportSidebarView` through
`RadiusNuxPrototypeBridge.swift`; it does not copy the sidebar into a new renderer.
`build-nux-preview.sh` builds a macOS 13+ dylib and sibling resource bundle.
The addon build and packaging include both. The C interface is declared in
`RadiusNuxPrototypeBridge.h`. Views and updates belong to the AppKit main thread;
the library must stay loaded for the lifetime of its views.

The adapter supplies synthetic tabs for the tutorial and the existing blank page
for color setup. It does not open a browser engine or access user browser data.

On Make it yours, only the native footer Space buttons accept input. Switching
restores that Space's full look and color draft without changing other drafts.
Continue validates the edited destination IDs and commits their colors in one
catalog write; Not now does not save colors. Tutorial/import previews remain
passive. Tab icons come from bounded embedded raster data or the committed
destination Profile's favicon cache, never a preview-triggered website request.

The walkthrough introduces seven sections over frosted glass: Start with ⌘L,
search, Tab for Actions, projects, chat with ⌘⇧E, terminals, and Spaces. The
terminal section demonstrates opening and multiplexing terminals. Each title
fades in over the entire onboarding viewport for 600 ms, holds for 2.7 seconds, then fades
out for 320 ms before the demo starts. The native palette keeps
one width, Actions uses the production command catalog/filtering, and the
project stays visible through the later lessons. New Terminal uses the
project-aware quick action from the unfiltered, empty composer, not a typed
search or the standalone Actions command. Quick-action labels and order are
extracted unchanged from production, including the group-specific rows when a
project is selected; the tutorial never disguises those as standalone actions. Prompt
letters never become keycaps. The title uses the same keycap design as the
demo. At 1×, a cue appears 1,400 ms before the action, presses and releases
over the final 600 ms before it, then remains visible for 400 ms. Reduced
Motion presents stable results. Space pauses or resumes the tutorial, and
The glass **Skip tutorial** button, Escape, or Return continues to sign-in.
VoiceOver exposes pause and skip actions.

Projects starts expanded with the native Add a project empty state and a
persistent trailing disclosure. Choosing a folder replaces that empty state
with its project group. Search/action fields and the chat draft show passive
text carets; they do not borrow keyboard focus or change live editor state.
The folder chooser and backdrop fade in together with an 8pt upward settle
over the shared 80ms interaction duration. Its progress comes from the tutorial
clock, so Pause, speed changes, replay, and Reduced Motion remain deterministic.
A simulated macOS pointer clicks Open, then the chooser holds for 250 ms at 1×.
Carets blink on that clock without taking focus. The project reveal holds for
three seconds at 1× and outlines its actual header. Return keycaps spell out
the key name. Chat/terminal split icons use the same glyphs as their native
quick actions rather than generic favicon placeholders.

The terminal demo labels each shortcut above the physical keycaps. Return opens
New Terminal, Return opens it in the current tab, and ⌘J splits below. The native split
geometry, cards, headers, and grouped sidebar row render both arrangements.
The existing terminal stays on the left, a second opens on the right, and a
third opens below the right-hand terminal. All use the same passive renderer;
no terminal is replaced with a webpage, and no PTY is started.
The two-finger gesture appears before the first switch to GTM; the lesson
stays in GTM afterward, with all Engineering terminals hidden.
Chat completes its browser-read event before revealing the answer one word at
a time. Streaming uses the tutorial clock (150ms per word), not a separate
timer, so Pause/Back freeze or rewind it and Reduced Motion shows the result.
The shared markdown token spans receive a clock-driven mask/fade on only the
newest word. An optional `TranscriptPlaybackContext` drives the shared work
timer and keeps the tool body mounted while its disclosure folds closed; live
conversations retain their existing timing when no playback provider exists.
Spaces first explains the gesture, then previews a leftward two-finger swipe.
The sidebar strip moves left to reveal GTM from the right, with no page slide.
The swipe cue stays briefly on the settled GTM Space.
Its snapshots contain only transparent sidebar controls. The production
`RadiusNativeSpaceBackdropPresentationView` blends cached space artwork across
the sidebar and outer frame over one untinted live glass surface. The native
theme paint and additive premultiplied-alpha compositor are reused unchanged;
normalized weights follow the sidebar's playback position without dimming the
midpoint, double-tinting the glass, or introducing a moving color seam.
The slower 650ms gesture is instructional pacing. Short interaction feedback
uses the shared 80ms token. Keycaps overlay the browser during a demonstration.
The production tour plays at 1× and opens sign-in after the final Space switch.
Search/history rows
load their bundled site favicons through the production native favicon field;
search queries retain the production search glyph. The offline GitHub page
follows the responsive pull-request dashboard inspected at 728px and 352px:
compact repository header, overflow navigation, blue create button, filter bar,
status counts and wrapping 16pt PR titles. Repository and PR contents are
synthetic; no live GitHub account information is included in the fixture.

## Preview the fullscreen unboxing

Run `bash radius/scripts/dev-nux-glass-prototype.sh` to play the text-only
unboxing. The blur builds in at the start. The surroundings then fade out while
the frozen frame sits inside the tutorial's native rounded window. Its blur
clears in place. Use **⇧⌘R**
to replay the unboxing or **⌘R** to start directly at the tutorial. Pass
`--glass-timing` or `--keypress-timing` to open an inspector directly.

## Tune the live onboarding tutorial

Run `RADIUS_NUX_PROTOTYPING=1 make dev-nux` from the repo root. While
onboarding is open, press **⌘T** for Keypress Timing, **⌘G** for Glass Transition,
**⌘K** for Keycap Design, or **⌘R** to replay from the start using your current settings. Glass Transition
previews the opening on the onboarding window itself. **Play Full Tutorial** or
closing the glass inspector starts the complete walkthrough. Edits apply for the
current launch. Keycap Design applies the selected style to headings and demo cues
as you watch, and can show resting or pressed samples.

## Explore the Mac details prototype

Run `bash radius/scripts/dev-nux-glass-prototype.sh --mac-details` to open
the AppKit preview. Use the four tabs to try the palette keycaps, add a sample
project, play or scrub the Space swipe, or drag the sample tab to Launch plan.
The prototype uses local sample content.

## Standalone prototype

The tutorial folder chooser uses compact AppKit button-cell bezels, system
folder artwork, and aligned 22pt table rows. Its list/group toolbar order,
trailing-aligned sizes, full-height rounded stripes, and header/footer rules
follow the bundled reference. The location title sits after its icon, vector
toolbar symbols remain sharp at Retina scale, and unavailable files use
tertiary text. The complete popup remains passive, without a filesystem
picker, responder-chain actions, or keyboard focus.

Standalone Swift + SwiftUI/AppKit application. No Electron, Vite, HTML, account,
Keychain, or browser database is involved.

```sh
bash radius/scripts/dev-import-prototype.sh
bash radius/scripts/dev-import-prototype.sh --entry settings --stage hub
bash radius/scripts/dev-import-prototype.sh --source arc --stage review --outcome partial
bash radius/scripts/dev-import-prototype.sh --source safari --stage safariExport
bash radius/scripts/dev-import-prototype.sh --check
```

The built app remains at `radius/.swift-build/import-prototype/Radius Import Prototype.app`
and can be opened independently. Use the window's **Preview** menu for sources,
screens, and outcomes; the macOS **Preview** menu switches light/dark/system appearance.
Re-run the launcher after editing Swift or shared Settings sources. `--build`
builds without opening a window. `--capture /absolute/path.png` captures the native
content view and exits, for visual checks without screen-recording permission.

## Existing Settings styling

`prepare-resources.py` reads the existing `settings_design_system.inc.mm` and
`settings_controls.inc.mm` geometry and `common/drawing.inc.mm` group colors.
It generates `SettingsTokens.generated.swift` in ignored build output. Changes to
those source tokens are picked up on the next launch; missing tokens fail the build.
Swift's controls follow the existing 13pt text, 28pt actions, 44/54pt rows, 12pt
group radius, 180pt sidebar, 52pt chrome, 18pt header, and monochrome buttons.
Sidebar material, system appearance, keyboard controls, native sheets, and the
file picker are AppKit/SwiftUI. Short interaction animation uses one 80ms token
and respects Reduce Motion. Increase Contrast adds group outlines.
Buttons, browser cards, sidebar rows, and menu triggers have hover feedback.
Buttons also distinguish pressed, selected, and disabled states; disabled
controls do not react to hovering. Native pickers and checkboxes retain their
system interactions.

The exact Radius Miniatures PNGs are extracted from the existing generated
Settings asset dictionary, including both sizes and both appearances. Browser
logos come from `radius/assets/settings/browser-import`. No new web-rendered designs are used. Browser navigation artwork retains
the production source attribution (YabDesign, MIT, Office Commun). This Swift adapter does not replace production
Settings controls or alter the existing Objective-C++ preview.

## Flow and ownership

The default wizard is **Choose browser → Review your move → Import / result**.
The welcome screen is the source picker; there is no separate introductory gate.
Supported data is selected by default and explained on the review. Browser
account boundaries automatically get separate destination profiles; names alone
never merge accounts into an existing Radius profile. Spaces preserve their names.
File routes default to the current Personal destination and rejoin the review
after their required export/file handoff. Safari’s export step reuses the current
Radius NUX `safari-export-menu.png` illustration beside the instructions.

Space identity is shown prominently in the review, selection, destination editor,
and successful results. `ImportedSpaceAppearance` carries the source color and
an optional emoji, symbol, or image. Arc keeps both icon and color; Dia keeps its
color without an invented icon. The plan snapshots appearances by source-space
ID independently of destination names. Fixture icons/colors are illustrative;
the real discovery adapter must supply the original source values.

Every supported browser uses the same review layout: checkable profile/space
labels spanning the top, a left-hand list of the data coming over, and the
browser cutout on the right. Arc and Dia use one row of space cards with no profile
row; selecting a space includes its source profile, and removing that profile’s
last selected space excludes its saved data too. Arc/Dia show their original
spaces; Chrome, Brave, Edge, Vivaldi, Chromium, Helium, Comet, and Aside use one
compact card per source profile. Its checkbox controls tabs and saved data
together, without a separate Tabs row. Safari reaches the same
layout through its export handoff and lists only supported saved-data categories.
Data-only selections show an empty destination preview, without invented imports
of tabs, spaces, or bookmarks as pinned tabs. The preview is projected from the
actual planned categories and retains source attribution for mixed-browser moves.
Selecting a space label changes the browser preview. Its separate checkbox
updates the import plan; unchecked candidates remain visible for reselection.
A profile checkbox controls all of that profile’s data. Original source names stay in the labels; destination names
appear in the preview. Each 760pt browser window has a native-scale 220pt sidebar
and the actual Radius blank-page view. Roughly half the page extends beyond the
right-hand clipping boundary. One browser window represents the destination.
Only checked spaces appear in the browser and its bottom switcher, using their
imported icon/color. Unchecking the active space selects another checked space;
when none remain, the preview shows an empty state. The left column is a compact
set of selectable rows for the active space, using Settings artwork on the left
and checkmarks on the right. Grouped data choices update the source profile’s
plan and remain visible when deselected. Extension access is available from the
Extensions context menu. Explanatory captions beneath the preview are omitted.
The source labels, horizontal sidebar gestures, and bottom switcher share
selection; each updates the same window and the data summary. Vertical scrolling
stays within the tab list. The footer reveals the selected icon when needed.
Transitions use 80ms and respect Reduce Motion.

`RadiusSidebarImportPreview.swift` composes the browser's navigation/address
header, recessed pin tiles, collapsed Projects section, Tabs, New Tab, tab groups,
single-line tab rows, and fixed bottom space switcher. The list scrolls separately.
The containing window owns one continuous glass/tint backdrop and outer outline.
The sidebar is transparent chrome; only the inset content page has inner corners,
so the sidebar does not look like a separate rounded card.
The launcher compiles these original production Swift files directly:

- `RadiusTabStyle.swift`: metrics, typography, palettes, pinned paint, favicon fallback, motion.
- `RadiusTabChromeLayout.swift`: exact tab/favicon/title/close geometry.
- `RadiusNativeTextRendering.swift` and `RadiusNativeTabPrimitives.swift`: actual native tab labels.
- `RadiusNativeGlassEffectView.swift` and `RadiusNativeTabSelectionSurface.swift`: actual material and selection rendering.
- `RadiusNativeTabChromeGlyphs.generated.swift`: exact browser glyph paths.
- `RadiusNativeBlankPageArtwork.swift`: original empty-page illustration.
- `RadiusNativeSpaces.swift` and `RadiusNativeTooltip.swift`: the retained browser
  space switcher, including adaptive dot density, compact icons, hit targets,
  keyboard selection, and manual overflow scrolling. Selection does not recenter
  the strip. Reordering is disabled in the preview because it has no persistence owner.
- Native navigation button and control views, glyphs, layout constants, and theme
  are extracted from the current browser sources. The fixture supplies tab
  presence without inventing back/forward history. AppKit supplies the traffic
  lights; those illustrative window buttons never act on the wizard window.
- Native group header, group surface, favicon rasterizer, chrome buttons, and folder artwork:
  actual collapsed/expanded group rendering. Standalone model declarations and
  pointer helpers are generated with engine-only space-transition checks omitted.
  Group interaction timing uses the shared 80ms token.
- The paint-only classes from `RadiusNativeBlankPage.swift` are extracted unchanged
  at build time, leaving its engine-dependent planner out of this standalone app.

Navigation SVGs are extracted from `RadiusNativeNavigationChrome.swift` at build
time. Shared source changes therefore reach the next prototype build directly.
The fixture adapter composes a browser preview; it does not start the browser
engine or load websites. The right-hand page is the native empty-page fixture. Arc folders are represented as tab groups, not code projects.
Previews include open tabs only when selected. Contents and identity are
snapshotted into the plan together. Sample sites and downloaded public favicons
are bundled fixtures (Google favicon service, 2026-11-12), with no runtime network
requests. Missing favicons use Radius's real dot-chip fallback.
The Calendar fixture uses Google's official Calendar 31 artwork, fetched on
2026-11-16 from `https://ssl.gstatic.com/calendar/images/dynamiclogo_2020q4/calendar_31_2x.png`.

The review's **Customize…** menu exposes categories, browser profiles, spaces,
destinations, and extensions. Each editor returns straight to review with
**Save Choices**; these screens are not required wizard steps. The Settings
sidebar is hidden while the wizard runs. Progress/results group by data type,
with per-browser details available on demand. The separate Apple Passwords
integration is no longer an automatic detour after a successful import.

- `ImportModel.swift`: plan, source capabilities, source profiles/spaces,
  destination mappings, route decisions, per-category work, and `ImportFlowManager`.
- `StubImportBackend`: synthetic discovery and deterministic outcomes; replace this
  boundary with the real importer later, preserving the plan/run split.
- `ImportViews.swift`: shared NUX/Settings journey and branch screens.
- `SettingsStyle.swift`: Swift adapter for existing Settings tokens and artwork.
- `PrototypeApp.swift`: independent native window, menus, launch parameters, captures.
- `ImportFlowChecks.swift`: focused state-machine checks, including denied access,
  targeted retry, account separation, background activity, and cancellation.

Browser imports, Safari ZIP, password CSV (including Firefox/Zen), bookmark HTML,
history JSON/CSV, extensions, and multiple browsers share the same
destination/review/execution/result path. Arc/Dia profiles keep their space
relationships. File imports can target an existing profile without creating one.
Each run captures its plan, so later edits cannot change its destination or categories.
Jobs survive navigation inside the running app. Retry only re-executes unfinished
items; Stop retains successes. Activity is in-memory and resets on app restart.

The file picker inspects only the selected filename/extension. It never reads the
contents, parses credentials, or mutates the export. **Use Sample** supplies fixtures.
Permissions, extension installs, Apple Passwords connection, imported stores, and
export cleanup are clearly simulated. Counts are illustrative, not measurements.
Future production work still needs real adapters, record-level deduplication,
durable storage, source capability detection, native permission handoffs, and
store installation approval.
