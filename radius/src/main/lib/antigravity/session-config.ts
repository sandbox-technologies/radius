import type { LoadSessionResponse } from '@agentclientprotocol/sdk'
import type { AcpClient } from '@main/lib/acp/connection.ts'
import {
  acpSelectConfig,
  acpSupportsAuto,
  applyAcpApprovalMode,
  applyAcpModel,
} from '@main/lib/acp/session-config.ts'
import type { BrowserShellPermissionMode } from '@shared/chat/contracts.ts'

export {
  acpSelectConfig as antigravitySelectConfig,
  acpSupportsAuto as antigravitySupportsAuto,
}

export function applyAntigravityApprovalMode(
  acp: Pick<AcpClient, 'setSessionConfigOption' | 'setSessionMode'>,
  sessionId: string,
  session: LoadSessionResponse,
  policy: BrowserShellPermissionMode | undefined,
): Promise<LoadSessionResponse> {
  return applyAcpApprovalMode(acp, sessionId, session, policy)
}

export function applyAntigravityModel(
  acp: Pick<AcpClient, 'setSessionConfigOption'>,
  sessionId: string,
  session: LoadSessionResponse,
  model: string | undefined,
  intelligence: string | undefined,
): Promise<LoadSessionResponse> {
  return applyAcpModel(acp, sessionId, session, model, intelligence, {
    provider: 'antigravity',
    label: 'Antigravity',
    allowLegacyVariants: true,
  })
}
