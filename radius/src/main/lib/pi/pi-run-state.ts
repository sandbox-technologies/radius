/** Cheap, process-owned lifecycle state. Reading shutdown/update eligibility
 * must never import the agent runner, model catalog or provider SDKs. */
export type PiRun = { requestId: string; aborted: boolean }
export interface ActivePiRun { run?: PiRun }
export const activePiRuns = new Map<string, ActivePiRun>()
export const hasActivePiRuns = (): boolean => activePiRuns.size > 0
