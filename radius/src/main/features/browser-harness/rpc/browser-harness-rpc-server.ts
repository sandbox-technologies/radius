import { browserHarnessService } from './browser-harness-service.ts'
import { webContents } from 'electron'
import { cloudVmController } from '@main/features/cloud-agents/cloud-vm-controller.ts'
import type { EnsureCloudHostOptions, RemoteHost } from '@main/lib/remote-macs/host.ts'
import { getBrowserPageSession } from '../page-session/index.ts'
import { subscribeRecordingGeometryHistory } from '../page-session/recording-geometry-history.ts'
import {
  BrowserHarnessRpcServer,
  type BrowserHarnessRpcConfig,
  type BrowserHarnessRpcPayload as BrowserHarnessRpcCorePayload,
} from './browser-harness-rpc-core.ts'
import type { BrowserHarnessRpcPayload } from './browser-harness-service.ts'

export type { BrowserHarnessRpcConfig }

async function handleCloudMacRpc(method: string, params: unknown): Promise<unknown> {
  const unwrapped = params && typeof params === 'object' && 'input' in params
    ? (params as { input?: unknown }).input
    : params
  const record = unwrapped && typeof unwrapped === 'object' ? (unwrapped as Record<string, unknown>) : {}
  if (method === 'cloud_mac.snapshot') {
    const enabled = cloudVmController.isAccountEnabled()
    return {
      enabled,
      hosts: enabled ? cloudVmController.getCachedCloudHosts() : [],
      stdioBridge: enabled ? cloudVmController.getStdioBridgeInfo() : null,
    }
  }
  if (method === 'cloud_mac.ensure') {
    const options: EnsureCloudHostOptions = {
      ...(typeof record.createNew === 'boolean' ? { createNew: record.createNew } : {}),
      ...(typeof record.vmId === 'string' && record.vmId ? { vmId: record.vmId } : {}),
      ...(typeof record.name === 'string' && record.name ? { name: record.name } : {}),
    }
    const host = await cloudVmController.ensureCloudHost(options)
    return {
      host,
      hosts: cloudVmController.getCachedCloudHosts(),
      stdioBridge: cloudVmController.getStdioBridgeInfo(),
    }
  }
  if (method === 'cloud_mac.conversation_host_changed') {
    const conversationId = typeof record.conversationId === 'string' ? record.conversationId : ''
    const host = record.host && typeof record.host === 'object' ? (record.host as RemoteHost) : null
    if (conversationId) {
      cloudVmController.updateConversationMachine(conversationId, host)
    }
    return { ok: true }
  }
  throw new Error(`Unknown Cloud Mac RPC method: ${method}`)
}

export function handleBrowserHarnessRpc(payload: BrowserHarnessRpcCorePayload) {
    if (payload.method === 'browser.promptHint') {
      const { context, text } = payload.params as { context?: Parameters<typeof browserHarnessService.buildPromptHint>[0]; text: string }
      return browserHarnessService.buildPromptHint(context, text)
    }
    if (typeof payload.method === 'string' && payload.method.startsWith('cloud_mac.')) {
      return handleCloudMacRpc(payload.method, payload.params)
    }
    return browserHarnessService.handleRpc(payload as BrowserHarnessRpcPayload)
}

export const browserHarnessRpcServer = new BrowserHarnessRpcServer(
  handleBrowserHarnessRpc,
  (targetId, send) => {
    if (process.env.INSPECTOR_AGENT_HARNESS !== '1') throw new Error('Recording transport is disabled.')
    const target = webContents.fromDevToolsTargetId(targetId)
    if (!target || target.isDestroyed()) throw new Error('Recording target is closed.')
    const history = getBrowserPageSession(target).recordingGeometryHistory
    return subscribeRecordingGeometryHistory(history, send, () => target.isDestroyed())
  },
)
