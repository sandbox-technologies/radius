import type { BrowserWindowModel } from '@inspector/browser-runtime'
import type { OmnibarOverlaySuggestion as Row } from '@shared/omnibar-overlay/contracts'
import type { OmniboxSubactions } from '@shared/navigation/omnibox/subactions'
import { getBrowserTabChromeTitle } from '@shared/tabs/browser-tab-title'
import { isChatComposerSurfaceUrl } from '@shared/tabs/chat-composer-surface'

export interface PaletteSpaces {
  list(): { id: string; name: string; active: boolean }[]
  select(id: string): Promise<void>
  rename(id: string, name: string): void
  create(): void
}

const groups = [
  ['', ['palette.change-space', 'palette.rename-space', 'palette.rename-tab', 'palette.new-space',
    'tabs.new', 'chat.new', 'terminal.new', 'files.picker', 'palette.new-window', 'tabs.search', 'palette.search-web',
    'tabs.previous', 'tabs.next', 'palette.mute', 'palette.unmute', 'tabs.close', 'palette.close-others',
    'palette.previous-space', 'palette.next-space', 'tabs.reopen-closed']],
  ['Pane', ['tabs.split-left', 'tabs.split-right', 'tabs.split-down', 'nav.back', 'nav.forward', 'nav.stop', 'tabs.reload']],
  ['Keys', ['help.shortcuts']],
  ['Settings', ['sidebar.toggle', 'app.open-settings', 'app.open-config', 'help.contact']],
] as const

/** Command order is stable while the palette is open, even after a settings or history refresh. */
export function windowCommandPalette(promptId: string, host: {
  model(): BrowserWindowModel
  spaces?: PaletteSpaces
  newWindow?: () => void
  tabCommand(id: number, command: 'mute' | 'unmute' | 'close-others'): Promise<unknown>
  web(): Promise<unknown>
  activate(id: number): Promise<unknown>
  renameTab(id: number, name: string): Promise<unknown>
  current(): boolean
}, base: OmniboxSubactions) {
  const row = (actionId: string, title: string, placeholder?: string): Row => ({
    id: promptId + ':' + actionId, actionId, title, url: '', type: 'radius-command', allowedToBeDefaultMatch: true,
    ...(placeholder ? { subaction: { id: actionId, label: title.replace(/…$/, ''), placeholder }, affordance: '›' } : {}),
  })
  const spaces = () => host.spaces?.list() ?? []
  const tab = () => {
    const model = host.model()
    return model.states.find(t => t.id === model.activeTabId)
  }
  const spaceRows = (items = spaces()) => items.map(space => ({ ...row('palette.space:' + space.id, space.name),
    affordance: space.active ? '✓' : undefined, sectionTitle: 'Spaces' }))
  function read(commands: Row[]) {
    const availableSpaces = spaces()
    const rows = new Map(commands.filter(r => r.actionId && !['address-bar.focus', 'tabs.new-in-active-group'].includes(r.actionId)
      && !r.actionId.startsWith('tabs.select-')).map(r => [r.actionId, r]))
    const add = (r: Row) => rows.set(r.actionId, r)
    if (availableSpaces.length) {
      add(row('palette.change-space', 'Change Space…', 'Search spaces…'))
      add(row('palette.rename-space', 'Rename Space', 'Enter a new space name…'))
      add(row('palette.new-space', 'New Space'))
    }
    if (availableSpaces.length > 1) {
      add(row('palette.previous-space', 'Previous Space'))
      add(row('palette.next-space', 'Next Space'))
    }
    if (host.newWindow) add(row('palette.new-window', 'New Window'))
    const active = tab()
    if (active) {
      add(active.muted ? row('palette.unmute', 'Unmute Tab') : row('palette.mute', 'Mute Tab'))
      if (host.model().ids.length > 1) add(row('palette.close-others', 'Close Other Tabs'))
    }
    if (active && !isChatComposerSurfaceUrl(active.url ?? '')) add(row('palette.rename-tab', 'Rename Tab', 'Enter a new tab name…'))
    if (active) add(row('palette.search-web', 'Search the Web…'))
    const ordered: Row[] = []
    for (const [sectionTitle, ids] of groups) {
      for (const id of ids) {
        const item = rows.get(id)
        if (item) { ordered.push({ ...item, sectionTitle }); rows.delete(id) }
      }
    }
    return [...ordered, ...[...rows.values()].sort((a, b) => a.title.localeCompare(b.title)).map(r => ({ ...r, sectionTitle: 'Commands' })),
      ...spaceRows(availableSpaces), ...host.model().states.map(t => ({ ...row('palette.tab:' + t.id, getBrowserTabChromeTitle(t)), sectionTitle: 'Tabs' }))]
  }

  async function perform(id: string) {
    if (!host.current()) throw Error('The palette target changed')
    if (id === 'palette.new-window' && host.newWindow) { host.newWindow(); return }
    const active = tab()
    if (active && ((id === 'palette.mute' && !active.muted) || (id === 'palette.unmute' && active.muted))) {
      await host.tabCommand(active.id, active.muted ? 'unmute' : 'mute')
      return
    }
    if (active && id === 'palette.close-others' && host.model().ids.length > 1) {
      await host.tabCommand(active.id, 'close-others')
      return
    }
    if (id === 'palette.previous-space' || id === 'palette.next-space') {
      const list = spaces(), index = list.findIndex(s => s.active)
      if (index >= 0 && list.length > 1) {
        const offset = id === 'palette.next-space' ? 1 : -1
        await host.spaces!.select(list[(index + offset + list.length) % list.length].id)
        return
      }
    }
    if (id === 'palette.search-web' && active) { await host.web(); return }
    if (id === 'palette.new-space' && spaces().length) { host.spaces!.create(); return }
    const space = spaces().find(s => id === 'palette.space:' + s.id)
    if (space) { if (!space.active) await host.spaces!.select(space.id); return }
    const target = host.model().states.find(t => id === 'palette.tab:' + t.id)
    if (target) { await host.activate(target.id); return }
    throw Error('The palette item is no longer available')
  }
  let commit: { id: string; run(): Promise<unknown> | void } | undefined
  const subactions: OmniboxSubactions = {
    async read(request, update) {
      commit = undefined
      const [path] = request.path
      if (!path?.startsWith('palette.')) return base.read(request, update)
      if (!host.current() || request.path.length !== 1) return []
      const name = request.query.trim()
      if (path === 'palette.change-space') return spaceRows().filter(r => r.title.toLowerCase().includes(name.toLowerCase()))
        .map(r => ({ ...r, sectionTitle: undefined }))
      const space = spaces().find(s => s.active), active = tab()
      const confirm = row('palette.confirm:' + request.revision, 'Rename to “' + name + '”')
      if (!name || name.length > 80) return []
      if (path === 'palette.rename-space' && space) {
        commit = { id: confirm.id, run: () => {
          if (!spaces().some(s => s.id === space.id && s.active)) throw Error('The active space changed')
          host.spaces!.rename(space.id, name)
        } }
      } else if (path === 'palette.rename-tab' && active && !isChatComposerSurfaceUrl(active.url ?? '')) {
        commit = { id: confirm.id, run: () => {
          if (tab()?.id !== active.id || isChatComposerSurfaceUrl(tab()?.url ?? '')) throw Error('The active tab changed')
          return host.renameTab(active.id, name)
        } }
      }
      return commit ? [confirm] : []
    },
    async perform(item) {
      if (!host.current()) throw Error('The palette target changed')
      if (item.actionId?.startsWith('palette.space:')) return perform(item.actionId)
      if (commit && commit.id === item.id) { const action = commit; commit = undefined; await action.run(); return }
      return base.perform(item)
    },
    dispose() { commit = undefined; base.dispose?.() },
  }
  return { read, perform, subactions }
}
