import type { BrowserHarnessRpcConfig } from './browser-harness-rpc-core'

/** Registration and cold host lifecycle do not execute browser tools. Import
 * the singleton server and its operations only when a turn/recording needs it.
 * The server owns concurrent startup and retry; this boundary adds no second
 * server, cached failure, or substitute configuration. */
export async function ensureBrowserHarnessRpcStarted(): Promise<BrowserHarnessRpcConfig> {
  const { browserHarnessRpcServer } = await import('./browser-harness-rpc-server')
  return browserHarnessRpcServer.ensureStarted()
}
