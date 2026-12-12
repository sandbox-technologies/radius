// The "parity" cases of test/tabs/lib/current-window-e2e-cases.mjs. Each one
// launches Radius through pnpm ['dev'], so pnpm test:macos-e2e runs
// this file alone.
import { registerPart } from './lib/current-window-e2e-cases.mjs'

registerPart('parity')
