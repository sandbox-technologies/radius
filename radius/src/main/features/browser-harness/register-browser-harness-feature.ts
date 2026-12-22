import { registerAgentTabUserControl } from './agent-tabs/agent-tab-user-control'
import { registerPreviewResumeHandler } from './preview/preview-resume-ipc'
import { registerBrowserHarnessCursorHandlers } from './cursor/browser-harness-cursor.ts'
import { registerAgentHarnessIpcHandlers } from './rpc/agent-harness-ipc.ts'
import { registerBrowserHarnessPaneResizeHandlers } from './session/pane-resize-events.ts'

export function registerBrowserHarnessFeature(
  cancelTurn: (request: { requestId: string; turnId: string }) => void,
  onTakeControl?: (request: { requestId: string; turnId: string }) => void,
): void {
  registerAgentTabUserControl(cancelTurn, onTakeControl)
  registerAgentHarnessIpcHandlers()
  registerPreviewResumeHandler()
  registerBrowserHarnessCursorHandlers()
  registerBrowserHarnessPaneResizeHandlers()
}
