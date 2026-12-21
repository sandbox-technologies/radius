# Chrome access native smoke test

This harness compiles the actual native settings implementation with a test
entrypoint, then runs it in the selected Electron lane. It checks standalone
source selection, attached picker cancellation, skip, fixture folder
approval, bookmark restoration, preserved window ownership, password consent,
failed-rescan retry, and import progress. It also checks readable Chrome and Firefox bypass the
extra screen and rejects invalid folder selections.

Use `make radius-electron-env` to resolve the exact Electron executable. Build
native addons first with `RADIUS_ELECTRON_EXEC_PATH=... pnpm build:native:addons`.
Run through the repository's pooled virtual display runner:

```sh
RADIUS_ELECTRON_EXEC_PATH=/absolute/path/to/Electron \
RADIUS_ELECTRON_HEADERS_DIR=/absolute/path/to/electron/headers/include/node \
.agents/skills/macos-virtual-display-lab/scripts/.build/virtual-display-run \
  --name 'Radius Chrome Import Test' \
  -- radius/test/native/browser-import-access/run.sh
```

The test cancels the real Chrome picker automatically. Four times, it pauses on a
picker inside its temporary `Chrome` fixture folder. Confirm that the only
file is the generated `Local State` fixture, then click **Allow Access** with
native UI automation or manually. Never approve the personal Chrome folder.
The test logs `FIXTURE_PICKER_READY` at those boundaries. No profiles, secrets,
or browser data are imported. Bookmark defaults use a separate test suite.

The runner prints its evidence directory containing `result.json`, native
screenshots, and `runtime.log`. It times out after three minutes. A failed
assertion produces a nonzero exit code and appears in `result.json`.

For the fast grant-to-consent-to-progress regression, set
`RADIUS_IMPORT_SMOKE_MODE=granted-progress`. This mode injects only the native
grant response, never opens a folder picker or reads Chrome, and verifies that
consent does not wait for profiles and loading retains the same window. It may
run on the normal display without the virtual display runner. The separate
`browser-import-granted-progress.test.ts` tests hold discovery pending to verify
loading-before-scan, refreshed profile selection, consent, retry, cancellation,
empty results, and worker failure.

Both modes also exercise the production N-API diagnostics callback during the
native modal loop, using synthetic picker outcomes. They verify callback order,
numeric timing, and callback release when the dialog returns. These outcomes
appear under `telemetry` in `result.json`; no Sentry requests are sent.
