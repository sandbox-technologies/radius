import * as React from 'react'

import type { PendingPermissionPrompt } from '@renderer/features/permissions/use-permission-prompts'
import type { UseBookmarkStateResult } from '@renderer/features/bookmarks/hooks/use-bookmark-state'
import type { TabSlotLeaf } from '@renderer/features/tabs/lib/tab-slots'
import type { WebContentsHandle } from '@renderer/features/tabs/runtime/tab-manager'
import type { BrowserTab } from '@renderer/features/tabs/hooks/use-contentview-runtime'
import type { BrowserCellActions } from '@renderer/features/shell/hooks/use-browser-cell-actions'

export interface BrowserCellPermissions {
  pending: PendingPermissionPrompt | null
  registerAnchor: ((rect: DOMRect | null) => void) | undefined
}

export interface BrowserCellContextValue {
  leaf: TabSlotLeaf
  tab: BrowserTab | null
  webContents: WebContentsHandle | null
  /** Container element ref the cell renders around its content (top
   *  bar + viewport). Used by overlays / measurement helpers; does
   *  NOT hold the live `<contentview>` element -- that lives in the
   *  active-contentview registry. */
  contentContainerRef: React.RefObject<HTMLDivElement | null>

  isFocused: boolean
  isFirstVisible: boolean
  isLastVisible: boolean
  isSplit: boolean

  cellUrl: string
  chatId: string | null
  diffProjectPath: string | null
  diffProjectLabel: string | null

  actions: BrowserCellActions
  permissions: BrowserCellPermissions
  bookmark: UseBookmarkStateResult


  /** Forward the cell's bound `<contentview>` element into the
   *  active-contentview registry. Closure over `leaf.id` so the
   *  caller (BrowserCellContent) doesn't need to know it. Pass null
   *  to detach (e.g. when the viewport unmounts). */
  bindContentView: (element: ContentViewElement | null) => void
  /** Cell focus dispatch; safe to call from pointer/focus capture. */
  requestFocus: () => void
  /** Close this split cell (only meaningful when isSplit is true). */
  closeSplit: () => void
}

const BrowserCellContext = React.createContext<BrowserCellContextValue | null>(null)

export function BrowserCellProvider({
  value,
  children,
}: {
  value: BrowserCellContextValue
  children: React.ReactNode
}) {
  return (
    <BrowserCellContext.Provider value={value}>
      {children}
    </BrowserCellContext.Provider>
  )
}

export function useBrowserCell(): BrowserCellContextValue {
  const value = React.useContext(BrowserCellContext)
  if (!value) {
    throw new Error('useBrowserCell must be used within a BrowserCellProvider')
  }
  return value
}
