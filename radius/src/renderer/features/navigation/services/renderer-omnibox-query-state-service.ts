import { rendererOmniboxLocalScopeService } from './renderer-omnibox-local-scope-service'
export * from '@shared/navigation/omnibox/query-state-service'
export type { OmniboxQueryStateHost as RendererOmniboxQueryStateHost } from '@shared/navigation/omnibox/query-state-service'
export type { OmniboxInputTransition as RendererOmniboxInputTransition } from '@shared/navigation/omnibox/query-state-service'
export type { OmniboxQuerySnapshot as RendererOmniboxQuerySnapshot } from '@shared/navigation/omnibox/query-state-service'
import { OmniboxQueryStateService as SharedOmniboxQueryStateService } from '@shared/navigation/omnibox/query-state-service'

export class RendererOmniboxQueryStateService extends SharedOmniboxQueryStateService {
  constructor(host: ConstructorParameters<typeof SharedOmniboxQueryStateService>[0],
    localScope: ConstructorParameters<typeof SharedOmniboxQueryStateService>[1] = rendererOmniboxLocalScopeService) {
    super(host, localScope)
  }
}
