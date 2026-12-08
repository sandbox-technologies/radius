import { setRuntimeProviderDebugSink } from '@shared/chat/browser-shell-runtime-provider-data'
import { debugHarnessSelection } from '../debug/harness-selection-debug-log'
setRuntimeProviderDebugSink(debugHarnessSelection)
export * from '@shared/chat/browser-shell-runtime-provider-data'
