import type { BrowserShellSpace } from '@shared/profiles/spaces'
import type { BrowserShellProfileWindowSession } from '@shared/tabs/tab-session'
import { defaultSpaceLook, spaceLookAccent } from '@shared/profiles/space-look'

/** Reuse imported tab artwork without reopening session/favicon databases on
 * Continue or theme edits. Live catalog data still owns names and appearance. */
export function refreshNuxAppearancePreview(
  prepared: ReturnType<typeof nuxAppearancePreview> | undefined,
  spaces: readonly BrowserShellSpace[],
  selectedSpaceId: string | undefined,
): ReturnType<typeof nuxAppearancePreview> | undefined {
  if (!prepared) return undefined
  const previews = new Map(prepared.spaces.map(space => [space.id, space]))
  // Match the native switcher's catalog limit and order. Selecting a Space
  // changes its active dot, never its position in the strip.
  const visible = spaces.slice(0, 100)
  const selected = visible.find(space => space.id === selectedSpaceId) ?? visible[0]
  const updated: ReturnType<typeof nuxAppearancePreview>['spaces'] = []
  for (const space of visible) {
    const preview = previews.get(space.id)
    if (!preview) return undefined
    updated.push({ ...preview, name: space.name, selected: true,
      colorHex: spaceLookAccent(space.look ?? defaultSpaceLook(space.color)),
      look: structuredClone(space.look ?? defaultSpaceLook(space.color)),
      icon: space.icon?.replace(/^symbol:/, ''),
    })
  }
  return { selectedSpaceID: selected?.id ?? '', spaces: updated }
}

/** Read-only projection of committed Spaces. Never rediscover a source browser
 * or read credentials just to render the appearance step. */
export function nuxAppearancePreview(
  spaces: readonly BrowserShellSpace[],
  selectedSpaceId: string | undefined,
  windowsForSpace: (space: BrowserShellSpace) => readonly BrowserShellProfileWindowSession[],
  cachedFavicon: (space: BrowserShellSpace, url: string) => string | undefined = () => undefined,
) {
  const visible = spaces.slice(0, 100)
  const selected = visible.find(space => space.id === selectedSpaceId) ?? visible[0]
  const order = new Map(visible.map((space, index) => [space.id, index]))
  // Allocate the bounded artwork budget to the selected Space first, but
  // restore catalog order before presenting the switcher.
  const projectionOrder = selected ? [selected, ...visible.filter(space => space.id !== selected.id)] : []
  let remainingTabs = 512
  let faviconBudget = 1024 * 1024
  return {
    selectedSpaceID: selected?.id ?? '',
    spaces: projectionOrder.map(space => {
      const windows = windowsForSpace(space)
      const tabs = windows.flatMap(window => window.tabs)
        .slice(0, Math.min(100, remainingTabs))
      remainingTabs -= tabs.length
      return {
        id: space.id, name: space.name, selected: true,
        colorHex: spaceLookAccent(space.look ?? defaultSpaceLook(space.color)),
        look: structuredClone(space.look ?? defaultSpaceLook(space.color)),
        icon: space.icon?.replace(/^symbol:/, ''),
        folderNames: windows.flatMap(window => window.groups.map(group => group.name.slice(0, 128))).slice(0, 32),
        previewItems: tabs.map(tab => {
          let domain = ''
          try { domain = new URL(tab.url).hostname } catch { /* Local pages have no domain. */ }
          const validIcon = (value: string) => value.length <= Math.min(128 * 1024, faviconBudget)
            && /^data:image\/(?:png|jpeg|gif|webp|x-icon|vnd.microsoft.icon);base64,[A-Za-z0-9+/=]+$/i.test(value)
          const existing = tab.favicons?.find(validIcon)
          const cached = existing ? undefined : cachedFavicon(space, tab.url)
          const favicon = existing ?? (cached && validIcon(cached) ? cached : undefined)
          if (favicon) faviconBudget -= favicon.length
          return { title: (tab.title ?? domain).slice(0, 512), domain: domain.slice(0, 512), pinned: tab.pinned === true,
            ...(favicon ? { faviconDataUrl: favicon } : {}) }
        }),
      }
    }).sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0)),
  }
}
