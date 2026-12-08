import { forgetProvidedTabContext } from '@main/lib/content-fetch/provided-tab-context'
import { radiusAgentHostManager } from '@main/lib/agent-runtime/host/agent-host-manager'
export { hasActivePiRuns } from './pi-run-state'
let generation = 0
let stopped = false

export function resetIdlePiSessions(): void {
  generation++
  radiusAgentHostManager.resetIdlePiSessions()
  forgetProvidedTabContext()
}

export function stopPiPrewarming(): void { stopped = true; generation++ }

export const prewarmPi = async (...args: Parameters<typeof import('./pi-runner')['prewarmPi']>) => {
  if (stopped) throw Error('Pi prewarming is stopped')
  const requestedGeneration = generation
  const runner = await import('./pi-runner')
  if (stopped || requestedGeneration !== generation) throw Error('Pi prewarming context changed during loading')
  return runner.prewarmPi(...args)
}
