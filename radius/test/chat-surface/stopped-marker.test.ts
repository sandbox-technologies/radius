import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'

import {
  buildStoppedChatStatusMessage,
  buildStoppedChatStatusNoticePayload,
  getStoppedChatStatusEventId,
} from '../../src/shared/chat/stopped-turn.ts'
import * as canonicalRadiusEventsModule from '../../../packages/chat-core/src/agent/canonical-radius-events.ts'
import * as radiusEventReducerModule from '../../../packages/chat-core/src/agent/radius-event-reducer.ts'

const radiusRoot = join(import.meta.dirname, '../..')
const canonicalRadiusEvents = (
  canonicalRadiusEventsModule as typeof canonicalRadiusEventsModule & { default?: typeof canonicalRadiusEventsModule }
).default ?? canonicalRadiusEventsModule
const radiusEventReducer = (
  radiusEventReducerModule as typeof radiusEventReducerModule & { default?: typeof radiusEventReducerModule }
).default ?? radiusEventReducerModule
const { createCanonicalRadiusAgentEvent } = canonicalRadiusEvents
const { RadiusAgentEventReducer } = radiusEventReducer

test('stopped chat status message uses compact transcript duration copy', () => {
  assert.equal(buildStoppedChatStatusMessage(272_000), 'You stopped after 4m 32s')
  assert.equal(buildStoppedChatStatusMessage(undefined), 'You stopped')
  assert.deepEqual(buildStoppedChatStatusNoticePayload(9_000), {
    level: 'info',
    message: 'You stopped after 9s',
    display: 'status',
    presentation: 'stopped',
  })
  assert.equal(getStoppedChatStatusEventId('turn-1'), 'turn-1:stopped-status')
})

test('stopped marker remains in transcript reducer state after the next turn starts', () => {
  const conversationId = `conversation-${Date.now()}`
  const reducer = new RadiusAgentEventReducer()

  reducer.apply(
    [
      createCanonicalRadiusAgentEvent({
        conversationId,
        turnId: 'turn-1',
        seq: 1,
        kind: 'turn.started',
        runId: 'run-1',
      }),
      createCanonicalRadiusAgentEvent({
        conversationId,
        turnId: 'turn-1',
        seq: 2,
        kind: 'system.notice',
        status: 'cancelled',
        runId: 'run-1',
        payload: {
          level: 'info',
          message: buildStoppedChatStatusMessage(9_000),
          display: 'status',
          presentation: 'stopped',
        },
      }),
    ],
    { isStreaming: false },
  )

  const stoppedSnapshot = reducer.getState()
  const stoppedItem = stoppedSnapshot.agentRuns[0]?.items.find((item) => item.kind === 'system')
  assert.equal(stoppedItem?.kind, 'system')
  if (stoppedItem?.kind === 'system') {
    assert.equal(stoppedItem.message, 'You stopped after 9s')
    assert.equal(stoppedItem.presentation, 'stopped')
  }

  reducer.apply([
    createCanonicalRadiusAgentEvent({
      conversationId,
      turnId: 'turn-2',
      seq: 1,
      kind: 'turn.started',
      runId: 'run-2',
    }),
  ])

  const nextTurnSnapshot = reducer.getState()
  const retainedStoppedItem = nextTurnSnapshot.agentRuns[0]?.items.find((item) => item.kind === 'system')
  assert.equal(retainedStoppedItem?.kind, 'system')
  if (retainedStoppedItem?.kind === 'system') {
    assert.equal(retainedStoppedItem.message, 'You stopped after 9s')
    assert.equal(retainedStoppedItem.presentation, 'stopped')
  }
})

test('chat turn service persists stopped status before the turn is finalized', async () => {
  const source = await readFile(join(radiusRoot, 'src/main/lib/chat/chat-turn-service.ts'), 'utf8')
  const stoppedStatusIndex = source.indexOf("appendServiceEvent(active, 'system.notice'")
  const stoppedPayloadIndex = source.indexOf('buildStoppedChatStatusNoticePayload(endPayload.durationMs)')
  const eventIdIndex = source.indexOf('getStoppedChatStatusEventId(active.turnId)', stoppedPayloadIndex)
  const completeIndex = source.indexOf('this.journal.completeTurn(active.turnId, status,')

  assert.ok(stoppedStatusIndex > 0)
  assert.ok(stoppedPayloadIndex > stoppedStatusIndex)
  assert.ok(eventIdIndex > stoppedPayloadIndex)
  assert.ok(completeIndex > eventIdIndex)
})

test('chat turn service gates all steering through explicit active-turn lifecycle', async () => {
  const source = await readFile(join(radiusRoot, 'src/main/lib/chat/chat-turn-service.ts'), 'utf8')
  const activeTurnInterfaceIndex = source.indexOf('interface ActiveTurn')
  const phaseTypeIndex = source.indexOf("type ActiveTurnPhase = 'launching' | 'running' | 'canceling' | 'ended'")
  const steerableHelperIndex = source.indexOf('function isTurnSteerable')
  const runningOnlySteerableIndex = source.indexOf("return active.phase === 'running'", steerableHelperIndex)
  const phaseFieldIndex = source.indexOf('phase: ActiveTurnPhase', activeTurnInterfaceIndex)
  const launchingPhaseIndex = source.indexOf("phase: 'launching'")
  const runningPhaseIndex = source.indexOf("active.phase = 'running'")
  const cancelTurnIndex = source.indexOf('cancelTurn(request: BrowserShellChatTurnCancelRequest)')
  const cancelingPhaseIndex = source.indexOf("active.phase = 'canceling'", cancelTurnIndex)
  const shouldEndWithoutRuntimeIndex = source.indexOf('const shouldEndWithoutRuntime = active.phase ===', cancelTurnIndex)
  const findActiveTurnIndex = source.indexOf('if (existingActive) {')
  const skipNonSteerableIndex = source.indexOf('!isTurnSteerable(existingActive)', findActiveTurnIndex)
  const steerTurnIndex = source.indexOf('async steerTurn(request: BrowserShellChatTurnSteerRequest)')
  const directSteerGuardIndex = source.indexOf('!isTurnSteerable(active)', steerTurnIndex)
  const steerShortcutIndex = source.indexOf('steerActiveTurnFromStartRequest(existingActive, request)')
  const scheduledRunIndex = source.indexOf('setImmediate(() =>')
  const cancelingBeforeRunIndex = source.indexOf("if (active.phase === 'canceling')", scheduledRunIndex)
  const endAbortedBeforeRunIndex = source.indexOf("this.endTurn(active, { ok: false, reason: 'aborted' })", cancelingBeforeRunIndex)
  const runPiTurnIndex = source.indexOf('this.runAgentTurn(active', scheduledRunIndex)

  assert.ok(phaseTypeIndex > 0)
  assert.ok(steerableHelperIndex > phaseTypeIndex)
  assert.ok(runningOnlySteerableIndex > steerableHelperIndex)
  assert.ok(phaseFieldIndex > activeTurnInterfaceIndex)
  assert.ok(launchingPhaseIndex > activeTurnInterfaceIndex)
  assert.ok(runningPhaseIndex > launchingPhaseIndex)
  assert.ok(shouldEndWithoutRuntimeIndex > cancelTurnIndex)
  assert.ok(cancelingPhaseIndex > shouldEndWithoutRuntimeIndex)
  assert.ok(steerShortcutIndex > skipNonSteerableIndex)
  assert.ok(skipNonSteerableIndex > findActiveTurnIndex)
  assert.ok(directSteerGuardIndex > steerTurnIndex)
  assert.ok(cancelingBeforeRunIndex > scheduledRunIndex)
  assert.ok(endAbortedBeforeRunIndex > cancelingBeforeRunIndex)
  assert.ok(runPiTurnIndex > endAbortedBeforeRunIndex)
  assert.doesNotMatch(source, /cancelRequested/)
  assert.doesNotMatch(source, /runStarted/)
})

test('chat turn service replaces active turns for edit resubmits instead of steering them', async () => {
  const source = await readFile(join(radiusRoot, 'src/main/lib/chat/chat-turn-service.ts'), 'utf8')
  const activeTurnBranchIndex = source.indexOf('if (existingActive) {')
  const replacementPolicyIndex = source.indexOf("request.request.restartPolicy === 'replace-active'", activeTurnBranchIndex)
  const replacementCancelIndex = source.indexOf('this.cancelActiveTurnForReplacement(existingActive, request.requestId)', replacementPolicyIndex)
  const steerIndex = source.indexOf('await this.steerActiveTurnFromStartRequest(existingActive, request)', replacementPolicyIndex)
  const staleEventGuardIndex = source.indexOf("warnChatSendDebug('chat-turn-service:append-agent-event-disposed'")

  assert.ok(activeTurnBranchIndex > 0)
  assert.ok(replacementPolicyIndex > activeTurnBranchIndex)
  assert.ok(replacementCancelIndex > replacementPolicyIndex)
  assert.ok(steerIndex > replacementCancelIndex)
  assert.ok(staleEventGuardIndex > 0)
})
