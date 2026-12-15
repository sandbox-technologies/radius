import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'

const repoRoot = resolve(import.meta.dirname, '../..')

function readBrowserShellSource(path: string): string {
  return readFileSync(resolve(repoRoot, path), 'utf8')
}

function cssRule(source: string, selector: string): string {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return source.match(new RegExp(`(?:^|\\n)${escapedSelector}\\s*\\{[^}]*\\}`, 's'))?.[0] ?? ''
}

test('tabs sidebar scroll body opts out of window dragging so wheel scrolling works over gaps', () => {
  const stylesSource = readBrowserShellSource('src/renderer/shared/styles/browser-shell.css')
  const sidebarRule = cssRule(stylesSource, '.tabs-sidebar')
  const headerRule = cssRule(stylesSource, '.tabs-sidebar__header')
  const scrollAreaRule = cssRule(stylesSource, '.tabs-sidebar__scroll-area')
  const tabRule = cssRule(stylesSource, '.tabs-sidebar__tab')
  const pinnedTabRule = cssRule(stylesSource, '.tabs-sidebar__pinned-tab')
  const resizeHandleRule = cssRule(stylesSource, '.tabs-sidebar__resize-handle')

  assert.match(sidebarRule, /-webkit-app-region:\s*drag;/)
  assert.match(headerRule, /-webkit-app-region:\s*drag;/)
  assert.match(scrollAreaRule, /-webkit-app-region:\s*no-drag;/)
  assert.match(tabRule, /-webkit-app-region:\s*no-drag;/)
  assert.match(pinnedTabRule, /-webkit-app-region:\s*no-drag;/)
  assert.match(resizeHandleRule, /-webkit-app-region:\s*no-drag;/)
})

test('tabs sidebar background hands off drag gestures to native window drag', () => {
  const sidebarSource = readBrowserShellSource('src/renderer/features/tabs/components/tabs-sidebar.tsx')

  assert.match(sidebarSource, /useDragOrClick\(/)
  assert.match(sidebarSource, /beginWindowDrag\(\{\s*screenX,\s*screenY\s*\}\)/)
  assert.match(sidebarSource, /onPointerDown=\{handleSidebarPointerDown\}/)
  assert.match(sidebarSource, /SIDEBAR_WINDOW_DRAG_INTERACTIVE_SELECTOR/)
  assert.match(sidebarSource, /\.tabs-sidebar__tab/)
  assert.match(sidebarSource, /\.tabs-sidebar__pinned-tab/)
  assert.match(sidebarSource, /\.tabs-sidebar__group-header/)
  assert.match(sidebarSource, /\.tabs-sidebar__resize-handle/)
})

test('the sidebar lists tabs without a Tabs heading, Clear button, or new chat row', () => {
  const sidebar = readBrowserShellSource('src/renderer/features/tabs/components/tabs-sidebar.tsx')
  assert.doesNotMatch(sidebar, /TabsSidebarTabsHeader|TabsSidebarFooter/)
})
