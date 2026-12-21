import type { OmnibarOverlaySuggestion as Row } from '@shared/omnibar-overlay/contracts'
import { buildConflictList, formatShortcutForDisplay, normalizeAcceleratorForCompare, normalizeAcceleratorForElectron,
  parseAccelerator, type BrowserKeybindingsSnapshot, type BrowserShortcutId } from '@shared/shortcuts/contracts'
import type { OmniboxSubactions } from './subactions'

/** Capture is local to AppKit. Only a confirmed, still-available command can change settings. */
export function withKeybindingEditor(base: OmniboxSubactions, catalog: () => readonly Row[],
  snapshot: () => BrowserKeybindingsSnapshot | undefined,
  save: (id: BrowserShortcutId, accelerator: string) => unknown): OmniboxSubactions {
  const prefix = 'keybinding:'
  let pending: { row: Row; id: BrowserShortcutId; accelerator: string } | undefined
  function validate(id: string, input: string) {
    const bindings = snapshot()
    const command = bindings?.commands.find(c => c.id === id && c.remappable)
    if (!bindings || !command || !catalog().some(r => r.actionId === id && !r.actionDisabledReason)) {
      return 'Command unavailable'
    }
    if (!input) return 'Press a shortcut'
    const accelerator = normalizeAcceleratorForElectron(input, bindings.platform)
    const parsed = parseAccelerator(input, bindings.platform)
    if (!accelerator || !parsed || (!parsed.modifiers.length && !/^F\d{1,2}$/.test(parsed.key))) {
      return 'Include a modifier key'
    }
    const key = normalizeAcceleratorForCompare(accelerator, bindings.platform)
    const other = bindings.commands.find(c => c.id !== id &&
      (normalizeAcceleratorForCompare(c.accelerator, bindings.platform) === key ||
        (key && c.normalizedAlternateAccelerators?.includes(key))))
    const conflict = buildConflictList(command.id, accelerator,
      Object.fromEntries(bindings.commands.map(c => [c.id, c.accelerator])), bindings.platform)[0]
    if (other || conflict) return 'Already used by ' + (other?.label ?? conflict.label)
    return { id: command.id, accelerator }
  }
  return {
    async read(request, update) {
      pending = undefined
      const [path] = request.path
      if (!path?.startsWith(prefix)) return base.read(request, update)
      if (request.path.length !== 1) return []
      const result = validate(path.slice(prefix.length), request.query)
      const id = prefix + request.revision
      if (typeof result === 'string') return [{ id, type: 'radius-subaction-status', title: result,
        actionDisabledReason: result, allowedToBeDefaultMatch: false, url: '' }]
      const row: Row = { id, type: 'radius-command', actionId: id, url: '', allowedToBeDefaultMatch: true,
        title: 'Save ' + formatShortcutForDisplay(result.accelerator), affordance: '↵' }
      pending = { ...result, row }
      return [row]
    },
    async perform(row) {
      if (!row.actionId?.startsWith(prefix)) return base.perform(row)
      const choice = pending
      pending = undefined
      if (!choice || choice.row.id !== row.id) throw Error('Shortcut selection expired')
      const result = validate(choice.id, choice.accelerator)
      if (typeof result === 'string') throw Error(result)
      await save(result.id, result.accelerator)
    },
    dispose() { pending = undefined; base.dispose?.() },
  }
}
