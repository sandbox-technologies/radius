// @vitest-environment jsdom

import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ProjectDropdown } from '../../src/renderer/internal-pages/newtab/components/project-dropdown'
import { useNewtabMenuState } from '../../src/renderer/internal-pages/newtab/use-newtab-menu-state'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true

// `missing` is derived from disk when main lists the entries, so a row flagged
// from an older read only becomes usable again if opening the menu re-reads it.
describe('new tab project dropdown missing folders', () => {
  let container: HTMLDivElement
  let root: Root
  let list: ReturnType<typeof vi.fn>

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    list = vi.fn(async () => ({ success: false as const }))
    ;(window as unknown as { browserShell?: unknown }).browserShell = {
      recentWorkspaces: { list, onChanged: () => () => {} },
    }
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    document.body.innerHTML = ''
    delete (window as unknown as { browserShell?: unknown }).browserShell
  })

  it('re-reads the recent projects when the menu opens', async () => {
    function Harness() {
      const triggerRef = React.useRef<HTMLButtonElement | null>(null)
      const { activeMenu, cardRef, portalOwnerId, toggleMenu } = useNewtabMenuState()
      return (
        <div ref={cardRef}>
          <button ref={triggerRef} type="button" onClick={() => toggleMenu('project')}>Project</button>
          <ProjectDropdown
            isOpen={activeMenu === 'project'}
            menuId="project"
            portalOwnerId={portalOwnerId}
            triggerRef={triggerRef}
            recentProjects={[{ path: '/tmp/radius', name: 'radius', lastOpened: 1, missing: true }]}
            archivedProjects={[]}
            attachedProjectPath={null}
            attachedProjectLabel={null}
            onRequestArchiveRecentProject={() => {}}
            onRestoreArchivedProject={() => {}}
            onRequestDeleteArchivedProject={() => {}}
            onSelectRecentProject={() => {}}
            onPickProject={() => {}}
            onClearAttachedProject={() => {}}
            onDismiss={() => {}}
          />
        </div>
      )
    }

    await act(async () => {
      root.render(<Harness />)
    })
    expect(list).not.toHaveBeenCalled()

    await act(async () => {
      container.querySelector('button')!.click()
    })
    expect(list).toHaveBeenCalledTimes(1)
  })
})
