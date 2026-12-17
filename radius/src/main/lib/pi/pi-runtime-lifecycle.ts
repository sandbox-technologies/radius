import { forgetProvidedTabContext } from '@main/lib/content-fetch/provided-tab-context'
import { call } from '../../radiusd/desktop'

export function resetIdlePiSessions(): void {
  forgetProvidedTabContext()
  void call('resetIdlePiSessions').catch(error => console.warn('Could not reset idle provider sessions', error))
}
