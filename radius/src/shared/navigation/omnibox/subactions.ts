import type { OmnibarOverlaySuggestion, OmnibarSubactionRequest } from '@shared/omnibar-overlay/contracts'

export interface OmniboxSubactions {
  read(request: OmnibarSubactionRequest, onUpdate?: (rows: OmnibarOverlaySuggestion[]) => void): Promise<OmnibarOverlaySuggestion[]>
  perform(row: OmnibarOverlaySuggestion): Promise<void>
  dispose?(): void
}
