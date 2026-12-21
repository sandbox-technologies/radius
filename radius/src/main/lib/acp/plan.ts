import type {
  RuntimeAgentPlanResponseInput,
  RuntimeAgentPlanResponseResult,
} from '@main/lib/agent-runtime/extensions/types.ts'

/**
 * Plan responses for ACP harnesses. ACP cannot pause a turn for approval, so
 * an ACP plan proposal is resolved after the turn: the selected action becomes
 * the next turn in Agent or Plan mode and PlanContinuationRuntimeGate makes
 * sure that turn starts in the requested chat mode.
 */
export function respondToAcpPlan(input: RuntimeAgentPlanResponseInput): RuntimeAgentPlanResponseResult {
  if (input.actionId === 'dismiss') {
    return { ok: true, resolution: 'dismissed', continuation: { kind: 'none' } }
  }
  const editedPlan = input.editedMarkdown?.trim()
  const plan = editedPlan || input.markdown?.trim()
  if (input.actionId === 'revise') {
    const guidance = input.guidance?.trim()
    if (!guidance) throw new Error('Plan revision requires guidance.')
    return {
      ok: true,
      resolution: 'revision-requested',
      continuation: {
        kind: 'next-turn',
        chatMode: 'plan',
        message: editedPlan
          ? `Revise this edited plan using the feedback below.\n\nEdited plan:\n\n${editedPlan}\n\nFeedback:\n\n${guidance}`
          : plan
            ? `Revise this plan using the feedback below.\n\nPlan:\n\n${plan}\n\nFeedback:\n\n${guidance}`
            : `Revise the plan using this feedback:\n\n${guidance}`,
      },
    }
  }
  if (input.actionId !== 'implement') throw new Error(`Unsupported ACP plan action: ${input.actionId}`)
  return {
    ok: true,
    resolution: 'accepted',
    continuation: {
      kind: 'next-turn',
      chatMode: 'agent',
      message: plan
        ? `Implement this approved plan:\n\n${plan}`
        : 'Implement the approved plan.',
    },
  }
}
