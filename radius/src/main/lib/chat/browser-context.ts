import type { BrowserShellChatTurnStartRequest } from '@shared/chat/contracts'
import type {
  RadiusAgentHostBrowserHarnessContext,
  RadiusAgentHostBrowserHarnessControlLease,
} from '@shared/agent-runtime/agent-host-contracts'

export function browserHarnessContextForTurn(
  request: BrowserShellChatTurnStartRequest,
  controlLease: RadiusAgentHostBrowserHarnessControlLease,
): RadiusAgentHostBrowserHarnessContext {
  const chatRequest = request.request
  return {
    identity: request.context.identity,
    currentBrowserTab: chatRequest.currentBrowserTab ?? request.context.currentBrowserTab,
    openBrowserTabs: chatRequest.openBrowserTabs?.length
      ? chatRequest.openBrowserTabs
      : request.context.openBrowserTabs,
    browserUrl: chatRequest.browserUrl ?? request.context.browserUrl,
    controlLease,
  }
}
