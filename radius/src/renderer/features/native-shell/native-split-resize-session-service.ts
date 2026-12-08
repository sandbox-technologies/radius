import { NativeSplitResizeSessionService } from '@shared/native-shell/split-resize-session'

// Unmanaged/legacy renderer adapter. Managed AppKit windows use the main-owned
// instance, which survives renderer detach and never forwards resize intents.
export { NativeSplitResizeSessionService }
export const nativeSplitResizeSessionService = new NativeSplitResizeSessionService()
