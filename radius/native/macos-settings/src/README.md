# macOS settings native bridge

`macos_settings_bridge.mm` is intentionally kept as the single node-gyp
translation unit for this addon. The implementation is split into focused
`.inc.mm` slices and imported from that entrypoint so existing static helpers,
Objective-C classes, and N-API callbacks keep the same linkage behavior while
the source is organized by responsibility.

Directory guide:

- `bridge/`: callback state, N-API argument/result glue, and addon exports.
- `common/`: snapshot parsing, asset lookup, color, image, and drawing helpers.
- `controllers/`: `PreferencesWindowController` lifecycle, rendering, actions,
  and modal ownership.
- `dialogs/`: browser import dialog state and subflows.
- `menus/`: profile and site menu helpers plus N-API menu surfaces.
- `ui/`: reusable AppKit views used by settings panes and dialogs.

Large UI assets stay outside the native translation unit. For example, the
settings Metal hero shader lives at `assets/settings/hero/metal_hero_shader.metal`
and is loaded through the common settings asset resolver so development and
packaged builds use the same resource path.
