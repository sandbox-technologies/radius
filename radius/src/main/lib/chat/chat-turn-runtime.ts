import { CHAT_AUTH_FALLBACK_EVENT, CHAT_CONVERSATION_CHANGED_EVENT, CHAT_DIFF_READY_EVENT } from '@shared/chat/contracts'
import { reportHarnessEvent } from '../agent-runtime/harness-events'
import { getNativeSettingsPreferences } from '@main/features/settings/settings-preferences-store'
import { historySync } from '@main/features/chat-history-sync'
import { shouldRecordChatTelemetry } from '../observability/chat-telemetry/config'
import { chatTurnTelemetryRecorder } from '../observability/chat-telemetry/chat-turn-recorder'
import { chatTurnSentryRecorder } from '../observability/chat-turn-sentry'
import { app, BrowserWindow, type WebContents } from 'electron'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { decodeTabId, encodeTabId, encodeWindowId } from '@sandbox-technologies/radius-cli/protocol'
import { call } from './radiusd-client'
import { olderRadiusd, queueResult } from './older-radiusd'
import type { HostEffect } from './turn-host'
import { BrowserTakeovers } from './browser-takeovers'
import type {
  BrowserShellChatTurnStartRequest,
  BrowserShellChatTurnControlAttachRequest,
  BrowserShellChatTurnControlDetachRequest,
} from '@shared/chat/contracts'
import { resolveRuntimeCwd } from './chat-turn-cwd'
import { harnessProviderForRuntimeModel } from './plan-continuation-runtime'
import { blockedWorkspaceActivity, isPathWithinWorkspace } from '@main/lib/workspace-activity-guard'
import {
  getProjectSettingsEnvironment,
  getProjectSettingsSnapshot,
} from '@main/features/project-settings/project-settings-service'
import { resolveSourceProjectPathForWorkspace } from '@main/features/worktrees/worktree-service'
import { radiusAutomationEnvironment } from '@main/features/automation/automation-server'
import { isPrivateBrowsingProfileId } from '@main/features/private-browsing/private-browsing'
import { getRuntimeManagedAgentSecretValuesForTurn } from '../agent-runtime/extensions/settings'
import { attachTabContextForTurn, type TurnTabContext } from '../content-fetch/resolve-tab-attachments'
import { loadRadiusProductSkillRuntimeContext, resolveSkillMentionPaths } from '../skills/skills-service'
import {
  registerBrowserHarnessCursorTurn,
  setBrowserHarnessCursorLabel,
  unregisterBrowserHarnessCursorTurn,
} from '@main/features/browser-harness/cursor/browser-harness-cursor'
import {
  adoptBrowserHarnessControlLease,
  releaseBrowserHarnessControlLease,
  reactivateBrowserHarnessControlLease,
  refreshBrowserHarnessControlLease,
} from '@main/features/browser-harness/rpc/browser-harness-control-lease'
import { browserSessions } from '@main/features/browser-harness/session'
import { agentTabsController } from '@main/features/browser-harness/agent-tabs/agent-tabs-controller'
import { withSentryMain } from '../observability/sentry-runtime'
import { reportTurnStallToSentry } from '../observability/agent-turn-stall-sentry'

function environment(request: BrowserShellChatTurnStartRequest, sender: WebContents, cwd: string) {
  const sourceProjectPath = resolveSourceProjectPathForWorkspace(cwd)
  const settings = getProjectSettingsSnapshot(sourceProjectPath).effective
  const surfaceMode = request.request.surfaceMode ?? request.context.surfaceMode
  // RADIUS_TAB_ID names the browser tab the agent is working in. A chat page
  // is its own tab; a docked chat works in the current browser tab, whose
  // `browserTabId` is the same number the renderer and the CLI use for it.
  // There is no fallback through the renderer handle (`tabId`): if the
  // context has no current tab, the chat host's own tab is the target.
  const currentBrowserTab = request.request.currentBrowserTab ?? request.context.currentBrowserTab
  const rawTabId =
    surfaceMode === 'chat-page' || !currentBrowserTab?.browserTabId
      ? String(request.context.identity.browserTabId)
      : currentBrowserTab.browserTabId
  const nativeTabId = decodeTabId(rawTabId)
  const window = BrowserWindow.fromWebContents(sender)
  return {
    ...getProjectSettingsEnvironment(sourceProjectPath),
    ...radiusAutomationEnvironment(
      {
        ...(nativeTabId !== null ? { tabId: encodeTabId(nativeTabId) } : {}),
        ...(window ? { windowId: encodeWindowId(window.id) } : {}),
      },
      { access: 'agent' },
    ),
    RADIUS_DEFAULT_BRANCH: settings.git.baseRef,
    RADIUS_PROJECT_ROOT: sourceProjectPath,
    RADIUS_WORKSPACE_NAME: path.basename(cwd),
    RADIUS_WORKSPACE_PATH: cwd,
  }
}

type Origin = { sender: WebContents; tabs?: TurnTabContext }
const origins = new Map<string, Origin>()
const preparing = new Map<string, { cwd: string; id: string; aborted: boolean; done: Promise<void> }>()
type Control = Extract<HostEffect, { type: 'started' }> & { heartbeat?: NodeJS.Timeout; attachments: Map<string, WebContents> }
const controls = new Map<string, Control>()
const takenOverTurnIds = new BrowserTakeovers()

function releaseControl(id: string, control: Control) {
  if (control.heartbeat) clearInterval(control.heartbeat)
  controls.delete(id)
  const lease = control.context.controlLease
  if (lease) {
    unregisterBrowserHarnessCursorTurn(lease)
    releaseBrowserHarnessControlLease(lease)
  }
}

// Only the desktop's leases expire here. The daemon owns the turns and
// announces the ones still running when a desktop connects again.
export function onDaemonDisconnect() {
  withSentryMain(sentry => sentry.addBreadcrumb({
    category: 'radiusd',
    message: 'radiusd disconnected',
    level: 'warning',
    data: { activeControlCount: controls.size },
  }))
  for (const [id, control] of controls) {
    releaseControl(id, control)
    chatTurnTelemetryRecorder.abandonTurn(id)
    chatTurnSentryRecorder.finish(id, 'disconnected')
  }
  origins.clear()
}

export function onEffect(effect: HostEffect) {
  if (effect.type === 'worker') return reportHarnessEvent(effect.event)
  if (effect.type === 'history') return historySync.changed()
  if (effect.type === 'measure') {
    const { start, requestId, trace } = effect
    chatTurnSentryRecorder.start({ ...start, requestId, trace, model: start.modelId })
    if (effect.share) chatTurnTelemetryRecorder.beginTurn(start)
    return
  }
  if (effect.type === 'finish') {
    chatTurnSentryRecorder.finish(effect.turnId, effect.end.status, effect.end.completedAt)
    if (effect.metrics) void chatTurnTelemetryRecorder.finishTurn(effect.turnId, effect.end, effect.metrics)
    return
  }
  if (effect.type === 'conversation' || effect.type === 'notify') {
    for (const window of BrowserWindow.getAllWindows()) {
      if (window.webContents.isDestroyed()) continue
      if (effect.type === 'conversation') window.webContents.send(CHAT_CONVERSATION_CHANGED_EVENT, effect.change)
      else if (effect.channel === CHAT_DIFF_READY_EVENT) window.webContents.send(CHAT_DIFF_READY_EVENT, effect.payload)
      else if (effect.channel === CHAT_AUTH_FALLBACK_EVENT) window.webContents.send(CHAT_AUTH_FALLBACK_EVENT, effect.payload)
    }
    return
  }
  if (effect.type === 'daemon-error') {
    withSentryMain(sentry => {
      sentry.addBreadcrumb({
        category: 'radiusd',
        message: 'radiusd ' + effect.operation,
        level: 'error',
        data: { operation: effect.operation, code: effect.code },
      })
      sentry.captureEvent({
        message: 'radiusd ' + effect.operation,
        level: 'error',
        tags: { component: 'radiusd', operation: effect.operation, code: effect.code },
      })
    })
    return
  }
  if (effect.type === 'stall') return reportTurnStallToSentry(effect.report)
  if (effect.type === 'cursor') {
    setBrowserHarnessCursorLabel(controls.get(effect.turnId)?.context.controlLease, effect.label)
    return
  }
  if (effect.type === 'started') {
    const lease = effect.context.controlLease
    if (!lease || controls.has(lease.turnId)) return
    const takenOver = takenOverTurnIds.has(lease.turnId)
    const origin = origins.get(lease.requestId)
    adoptBrowserHarnessControlLease(lease, effect.provider, takenOver ? 'user-takeover' : 'active')
    if (!takenOver && origin && !origin.sender.isDestroyed()) registerBrowserHarnessCursorTurn(lease, origin.sender)
    const attachments = new Map<string, WebContents>()
    const heartbeat = takenOver ? undefined : setInterval(() => {
      if (!origin || !origin.sender.isDestroyed() || [...attachments.values()].some((w) => !w.isDestroyed())) {
        refreshBrowserHarnessControlLease(lease)
      }
    }, 5000)
    controls.set(lease.turnId, { ...effect, heartbeat, attachments })
    return
  }
  const origin = origins.get(effect.requestId)
  if (effect.type === 'compacted') {
    origin?.tabs?.observe([{ payload: { tool: { kind: 'compaction' } } }])
    return
  }
  origin?.tabs?.end(effect.ok)
  origins.delete(effect.requestId)
  for (const [id, control] of controls) {
    const { context } = control
    const lease = context.controlLease
    if (lease?.requestId !== effect.requestId) continue
    takenOverTurnIds.delete(id)
    releaseControl(id, control)
    void Promise.resolve(browserSessions.peek(context)?.releaseAgentControlledTabsAtTurnEnd(context))
      .finally(() => agentTabsController.releaseOwner(context))
      .catch(console.warn)
  }
}

export const chatTurnService = {
  async write(write: import('@shared/chat/contracts').ConversationWrite, sender: WebContents) {
    switch (write.type) {
      case 'submit': {
        const { request } = write
        if (!request.conversationId || request.context.identity.conversationId !== request.conversationId ||
            request.sessionId !== request.context.identity.sessionId) throw Error('Invalid conversation identity')
        return this.startTurn(request, sender, write.steer)
      }
      case 'replyToPermission': return call('replyToChatPermission', write.payload)
      case 'replyToPlan': return call('replyToPlan', write.payload)
      case 'resolveQuestion':
        return await call('resolveAsyncQuestion', write.payload)
          ? { ok: true } : { ok: false, error: 'This question is no longer available.' }
      case 'queue':
        return queueResult(await call('updateQueue', write.command))
      case 'cancel':
        await this.cancelConversation(write.conversationId)
        break
      case 'select-runtime':
        await call('selectRuntime', write.identity, write.runtime)
          .catch(error => olderRadiusd.selectRuntime(error, write.identity, write.runtime))
        break
      default: throw Error('Unknown conversation operation')
    }
    return { ok: true }
  },
  async startTurn(request: BrowserShellChatTurnStartRequest, sender: WebContents,
    steer?: { strict?: boolean; expectedTurnId?: string }) {
    const cwd = resolveRuntimeCwd(request)
    let finish!: () => void
    const done = new Promise<void>((resolve) => { finish = resolve })
    const pending = { cwd, id: request.conversationId, aborted: false, done }
    preparing.set(request.requestId, pending)
    const provider = harnessProviderForRuntimeModel(request.context.runtime.model) ?? request.context.runtime.provider
    try {
      if (blockedWorkspaceActivity(cwd)) throw Error('Workspace is being deleted.')
      const [secretValues, radiusProductSkills, mentions, tabs] = await Promise.all([
        getRuntimeManagedAgentSecretValuesForTurn(provider, request.context.runtime.credentialSource),
        loadRadiusProductSkillRuntimeContext().catch(() => undefined),
        resolveSkillMentionPaths(request.request.mentionContexts),
        attachTabContextForTurn(request).catch(() => undefined),
      ])
      if (pending.aborted || blockedWorkspaceActivity(cwd)) throw Error('Cancelled before startup.')
      if (mentions) request.request.mentionContexts = mentions
      origins.set(request.requestId, { sender, tabs })
      const host = {
        cwd,
        secretValues,
        radiusProductSkills,
        environment: environment(request, sender, cwd),
        shareTelemetry: shouldRecordChatTelemetry(getNativeSettingsPreferences().shareChatTelemetry, process.env, { isPackaged: app.isPackaged }),
        privateBrowsing: isPrivateBrowsingProfileId(request.context.identity.profileId),
        syncHistory: getNativeSettingsPreferences().syncChatHistory,
      }
      if (steer) {
        const result = await call('steerConversation', request, host, steer)
          .catch(error => olderRadiusd.steerConversation(error, request, host, steer))
        if (!result.queued) {
          origins.delete(request.requestId)
          tabs?.end(result.ok)
        }
        return result
      }
      if (request.queue) {
        await call('enqueue', request, host)
        if (pending.aborted) {
          await call('updateQueue', { action: 'remove', conversationId: pending.id, id: request.requestId })
          await call('cancelTurn', { requestId: request.requestId })
          throw Error('Cancelled during startup.')
        }
        return {
          ok: true,
          requestId: request.requestId,
        } as import('@shared/chat/contracts').BrowserShellChatTurnStartResponse
      }
      const response = await call('startTurn', request, host)
      if (!response.ok || response.requestId !== request.requestId) origins.delete(request.requestId)
      // A stop can reach radiusd before a retry has finished forking.
      // Target only this request, never a different turn it joined.
      if (pending.aborted && response.ok && response.requestId === request.requestId) {
        await call('cancelTurn', { requestId: request.requestId })
        throw Error('Cancelled during startup.')
      }
      return response
    } catch (error) {
      origins.delete(request.requestId)
      throw error
    } finally {
      if (preparing.get(request.requestId) === pending) preparing.delete(request.requestId)
      finish()
    }
  },
  attachBrowserControl(request: BrowserShellChatTurnControlAttachRequest, sender: WebContents) {
    const control = controls.get(request.turnId)
    if (!control || control.conversationId !== request.conversationId) return { ok: true, active: false }
    const attachmentId = randomUUID()
    control.attachments.set(attachmentId, sender)
    const lease = control.context.controlLease
    if (lease && reactivateBrowserHarnessControlLease(lease)) registerBrowserHarnessCursorTurn(lease, sender)
    return { ok: true, active: true, attachmentId }
  },
  detachBrowserControl(request: BrowserShellChatTurnControlDetachRequest, sender: WebContents) {
    const control = controls.get(request.turnId)
    if (control?.attachments.get(request.attachmentId) === sender) control.attachments.delete(request.attachmentId)
  },
  cancelTurn(request: import('@shared/chat/contracts').BrowserShellChatTurnCancelRequest) {
    const pending = request.requestId && preparing.get(request.requestId)
    if (pending) pending.aborted = true
    void call('cancelTurn', request).catch(console.warn)
  },
  takeOverTurn(request: { requestId: string; turnId: string }) {
    takenOverTurnIds.add(request.turnId)
    const control = controls.get(request.turnId)
    if (control?.heartbeat) {
      clearInterval(control.heartbeat)
      control.heartbeat = undefined
    }
  },
  cancelConversation(id: string) {
    for (const pending of preparing.values()) if (pending.id === id) pending.aborted = true
    return call('cancelConversation', id)
  },
  async hasActiveProject(path: string) {
    return (
      [...preparing.values()].some((item) => isPathWithinWorkspace(item.cwd, path)) ||
      (await call('hasActiveProject', path))
    )
  },
  async stopProject(path: string) {
    const starts = [...preparing.values()].filter(item => isPathWithinWorkspace(item.cwd, path))
    for (const pending of starts) pending.aborted = true
    await Promise.all(starts.map(item => item.done))
    return call('stopProject', path)
  },
}
