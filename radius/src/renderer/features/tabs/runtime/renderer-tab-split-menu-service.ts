import {
  buildSplitWithTabMenuCommands,
  buildSplitWithTabMenuEntries,
  splitTabIdsForSourceTab,
  type HoverCardActionTab,
  type SplitWithTabMenuEntry,
} from '../lib/tab-hover-card-actions'
import type {
  SplitWithTabMenuCommand,
  SplitWithTabMenuCommandAction,
  SplitWithTabMenuShowResponse,
} from '@shared/split-with-tab/contracts'
import type {
  RendererSplitRevisionOptions,
  RendererSplitTabWithNewTabOptions,
  RendererSplitTabWithTabOptions,
} from './renderer-tab-split-service'

export interface RendererTabSplitMenuSource {
  nativeLayoutRevision: number
  nativeRevision: number
  tabs: readonly HoverCardActionTab[]
  tabSlots: readonly {
    leaves: readonly { id: string; tabId: number }[]
  }[]
  moveSplitTab: (
    tabId: number,
    direction: 'left' | 'right',
    options?: RendererSplitRevisionOptions,
  ) => Promise<unknown> | unknown
  separateTabFromSplit: (
    tabId: number,
    options?: RendererSplitRevisionOptions,
  ) => Promise<unknown> | unknown
  splitTabWithNewTab: (
    direction: 'left' | 'right' | 'down' | 'up',
    options?: RendererSplitTabWithNewTabOptions,
  ) => Promise<unknown> | unknown
  splitTabWithTab: (
    tabId: number,
    direction: 'left' | 'right',
    options?: RendererSplitTabWithTabOptions,
  ) => Promise<unknown> | unknown
}

export interface RendererTabSplitMenuFaviconService {
  prepare: (favicon: string | undefined) => Promise<unknown>
  resolve: (favicon: string | undefined) => string | null | undefined
}

export interface RendererTabSplitMenuPrepareRequest {
  includeCommands: boolean
  sourceTabId: number
}

export interface RendererTabSplitMenuApplyRequest {
  sourceNativeLayoutRevision?: number
  sourceNativeRevision?: number
  sourceCellId?: string | null
  sourceTabId: number
}

export interface RendererTabSplitMenuPresentation {
  commands?: SplitWithTabMenuCommand[]
  sourceNativeLayoutRevision: number
  sourceNativeRevision: number
  tabs: SplitWithTabMenuEntry[]
}

type ResolvedSource = {
  excludedTabIds: ReadonlySet<number>
  source: RendererTabSplitMenuSource
  sourceTabId: number
}

/**
 * Application-service boundary for split-menu data and commands.
 *
 * Presentation code receives only prepared rows and semantic responses. Every
 * query is rebuilt from the latest Electron-backed source snapshot, and every
 * command revalidates the source tab/cell before delegating to the existing
 * revision-fenced split runtime.
 */
export class RendererTabSplitMenuService {
  constructor(
    private readonly getSource: () => RendererTabSplitMenuSource,
    private readonly favicons: RendererTabSplitMenuFaviconService,
  ) {}

  async prepare(
    request: RendererTabSplitMenuPrepareRequest,
  ): Promise<RendererTabSplitMenuPresentation | null> {
    const initial = this.resolveSource({ sourceTabId: request.sourceTabId })
    if (!initial) return null
    await Promise.all(
      initial.source.tabs
        .filter((tab) => !initial.excludedTabIds.has(tab.tabId))
        .map((tab) => this.favicons.prepare(tab.favicons?.[0])),
    )

    const current = this.resolveSource({ sourceTabId: request.sourceTabId })
    if (!current) return null
    const tabs = buildSplitWithTabMenuEntries(
      request.sourceTabId,
      current.source.tabs,
      this.favicons.resolve,
      current.excludedTabIds,
    )
    return {
      tabs,
      sourceNativeRevision: current.source.nativeRevision,
      sourceNativeLayoutRevision: current.source.nativeLayoutRevision,
      ...(request.includeCommands
        ? {
            commands: buildSplitWithTabMenuCommands(
              request.sourceTabId,
              [...current.excludedTabIds],
            ),
          }
        : {}),
    }
  }

  async apply(
    response: SplitWithTabMenuShowResponse,
    request: RendererTabSplitMenuApplyRequest,
  ): Promise<boolean> {
    if (response.action === 'cancel' || response.action === 'dismiss') return true

    const resolved = this.resolveSource(request)
    if (!resolved) return false
    if (response.action === 'select') {
      if (
        typeof response.tabId !== 'number'
        || resolved.excludedTabIds.has(response.tabId)
        || !resolved.source.tabs.some((tab) => tab.tabId === response.tabId)
      ) return false
      const targetTabId = response.tabId
      return await this.applyMutation(resolved, () => (
        resolved.source.splitTabWithTab(targetTabId, 'right', {
          anchorTabId: request.sourceTabId,
          ...this.revisionOptions(request),
        })
      ))
    }

    if (!this.commandEnabled(response.action === 'add-down-split' || response.action === 'add-up-split' ? 'add-right-split' : response.action, resolved)) return false
    switch (response.action) {
      case 'add-down-split':
      case 'add-up-split':
        return await this.applyMutation(resolved, () => (
          resolved.source.splitTabWithNewTab(response.action === 'add-up-split' ? 'up' : 'down', {
            anchorTabId: request.sourceTabId,
            ...this.revisionOptions(request),
          })
        ))
      case 'new-tab':
      case 'add-right-split':
        return await this.applyMutation(resolved, () => (
          resolved.source.splitTabWithNewTab('right', {
            anchorTabId: request.sourceTabId,
            ...this.revisionOptions(request),
          })
        ))
      case 'add-left-split':
        return await this.applyMutation(resolved, () => (
          resolved.source.splitTabWithNewTab('left', {
            anchorTabId: request.sourceTabId,
            ...this.revisionOptions(request),
          })
        ))
      case 'move-tab-left':
        return await this.applyMutation(resolved, () => (
          resolved.source.moveSplitTab(
            request.sourceTabId,
            'left',
            this.revisionOptions(request),
          )
        ))
      case 'move-tab-right':
        return await this.applyMutation(resolved, () => (
          resolved.source.moveSplitTab(
            request.sourceTabId,
            'right',
            this.revisionOptions(request),
          )
        ))
      case 'separate-tab-from-split':
        return await this.applyMutation(resolved, () => (
          resolved.source.separateTabFromSplit(
            request.sourceTabId,
            this.revisionOptions(request),
          )
        ))
      default:
        return false
    }
  }

  private async applyMutation(
    resolved: ResolvedSource,
    mutation: () => Promise<unknown> | unknown,
  ): Promise<boolean> {
    const beforeNativeRevision = resolved.source.nativeRevision
    const beforeNativeLayoutRevision = resolved.source.nativeLayoutRevision
    await mutation()
    const current = this.getSource()
    return (
      current.nativeRevision !== beforeNativeRevision ||
      current.nativeLayoutRevision !== beforeNativeLayoutRevision
    )
  }

  private revisionOptions(
    request: RendererTabSplitMenuApplyRequest,
  ): RendererSplitRevisionOptions {
    return {
      ...(request.sourceNativeRevision === undefined
        ? {}
        : { expectedRevision: request.sourceNativeRevision }),
      ...(request.sourceNativeLayoutRevision === undefined
        ? {}
        : { expectedLayoutRevision: request.sourceNativeLayoutRevision }),
    }
  }

  private commandEnabled(
    action: SplitWithTabMenuCommandAction,
    resolved: ResolvedSource,
  ): boolean {
    const command = buildSplitWithTabMenuCommands(
      resolved.sourceTabId,
      [...resolved.excludedTabIds],
    ).find((candidate) => candidate.action === action)
    return command !== undefined && command.enabled !== false
  }

  private resolveSource(
    request: RendererTabSplitMenuApplyRequest,
  ): ResolvedSource | null {
    const source = this.getSource()
    if (
      (request.sourceNativeRevision !== undefined &&
        request.sourceNativeRevision !== source.nativeRevision) ||
      (request.sourceNativeLayoutRevision !== undefined &&
        request.sourceNativeLayoutRevision !== source.nativeLayoutRevision)
    ) return null
    if (!source.tabs.some((tab) => tab.tabId === request.sourceTabId)) return null
    const slot = source.tabSlots.find((candidate) =>
      candidate.leaves.some((leaf) => leaf.tabId === request.sourceTabId),
    )
    const leaf = request.sourceCellId
      ? slot?.leaves.find((candidate) => (
          candidate.id === request.sourceCellId
          && candidate.tabId === request.sourceTabId
        )) ?? null
      : slot?.leaves.find((candidate) => candidate.tabId === request.sourceTabId) ?? null
    if (request.sourceCellId && !leaf) return null
    return {
      excludedTabIds: splitTabIdsForSourceTab(request.sourceTabId, source.tabSlots),
      source,
      sourceTabId: request.sourceTabId,
    }
  }
}
