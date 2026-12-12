# Radius release tooling

[Release Kit](../.release-kit/config.yml) runs the build for each architecture.
[Electron Builder](../electron-builder.yml) defines what ships. Both use paths
relative to the Radius app directory.

| Stage | What runs |
| --- | --- |
| Prepare | `prepare-env.sh` checks public build settings. `native-cache.mjs` restores and saves compiled add-ons around `pnpm build:app`. |
| Check the build | `lint-packaging.mjs` reads the builder YAML and checks the imports in the built main and preload bundles against the package manifest and unpack rules. |
| Package | Electron Builder calls `normalize-mac-frameworks.cjs` after packing to repair framework layouts and prune platform-specific files. |
| Verify the app | `verify/runtime.mjs` checks the ASAR, dependencies, native binaries, size budgets and startup configuration. `verify/icons.mjs` checks ICNS artwork and runtime PNGs. Both use `app-bundle.mjs` to locate the app. |
| Symbolicate crashes | `symbols/download-electron.mjs` fetches matching Electron symbols. `symbols/upload-sentry.mjs` checks the receipt and Mach-O UUIDs before uploading. |

## Local checks

Run from `radius/`. Build first so the linter can inspect the emitted imports.
The packaging tests create temporary app bundles and real ASAR archives.

```sh
pnpm build
pnpm test:release-packaging
node release/verify/icons.mjs --resources-only
```

For an existing arm64 release build, run the checks against the packaged files.

```sh
pnpm verify:packaged-runtime dist/mac-arm64/Radius.app --arch arm64
node release/verify/icons.mjs dist/mac-arm64/Radius.app
```

Tests that launch Electron live under [test](../test/). The packaged chat and
Rampart checks are available through `pnpm verify:packaged-chat-newtab` and
`pnpm verify:packaged-rampart`, each followed by the path to the app. Keep
synthetic bundles in [test/packaging/fixtures](../test/packaging/fixtures/)
and performance measurements in [benchmarks](../benchmarks/).
