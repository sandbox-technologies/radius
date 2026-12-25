export const COMPOSER_SHORTCUTS = [
  { action: 'model-picker', label: 'Choose Chat Model', accelerator: 'CommandOrControl+P' },
  { action: 'effort-picker', label: 'Choose Reasoning Effort', accelerator: 'Alt+T' },
  { action: 'speed-toggle', label: 'Toggle Fast Mode', accelerator: 'Alt+F' },
  { action: 'provider-previous', label: 'Previous Model Provider', accelerator: 'CommandOrControl+Shift+Up' },
  { action: 'provider-next', label: 'Next Model Provider', accelerator: 'CommandOrControl+Shift+Down' },
  ...([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).map(number => ({
    action: `model-select-${number}` as const, label: `Select Model ${number}`, accelerator: `Alt+${number}`,
  })),
] as const
export type ComposerShortcutAction = typeof COMPOSER_SHORTCUTS[number]['action']
export type ComposerKeyEvent = Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'isComposing' | 'repeat' | 'defaultPrevented'>
export type ComposerKeybindings = {
  matches: (event: ComposerKeyEvent, action: ComposerShortcutAction) => boolean
  label: (action: ComposerShortcutAction) => string | null
  isMac: boolean
}
export function isMacKeyboard(): boolean {
  return typeof navigator === 'undefined' || /Mac|iPhone|iPad/.test(navigator.platform)
}
/** Match physical letters/digits so Option-produced characters and non-US layouts work. */
export function matchesComposerAccelerator(event: ComposerKeyEvent, accelerator: string | null, isMac: boolean): boolean {
  if (!accelerator || event.defaultPrevented || event.isComposing || event.repeat) return false
  const tokens = accelerator.toLowerCase().split('+')
  const normalizeKey = (key: string) => key.toLowerCase().replace(/^arrow/, '').replace(/^escape$/, 'esc').replace(/^return$/, 'enter').replace(/^plus$/, '+').replace(/^space$/, ' ')
  const key = normalizeKey(tokens.pop()!)
  const mod = tokens.includes('commandorcontrol') || tokens.includes('cmdorctrl')
  const command = tokens.some(token => ['command', 'cmd', 'meta', 'super'].includes(token)) || mod && isMac
  const control = tokens.some(token => ['control', 'ctrl'].includes(token)) || mod && !isMac
  const alt = tokens.includes('alt') || tokens.includes('option')
  if (event.metaKey !== command || event.ctrlKey !== control || event.altKey !== alt || event.shiftKey !== tokens.includes('shift')) return false
  const physicalKey = /^(Key[A-Z]|Digit[0-9])$/.test(event.code) ? event.code.replace(/^(Key|Digit)/, '').toLowerCase() : ''
  const eventKey = normalizeKey(event.key)
  return key === eventKey || key === physicalKey
}
export function defaultComposerKeybindings(isMac = isMacKeyboard()): ComposerKeybindings {
  return {
    isMac,
    matches: (event, action) => matchesComposerAccelerator(event, COMPOSER_SHORTCUTS.find(item => item.action === action)?.accelerator ?? null, isMac),
    label: action => {
      const accelerator = COMPOSER_SHORTCUTS.find(item => item.action === action)?.accelerator
      if (!accelerator) return null
      return isMac ? macAcceleratorLabel(accelerator) : accelerator.replace('CommandOrControl', 'Ctrl')
    },
  }
}
// Apple's ⌃⌥⇧⌘ order, matching NORMALIZED_MODIFIER_ORDER in radius/src/shared/shortcuts/contracts.ts.
const MAC_MODIFIER_SYMBOLS = [['Control', '⌃'], ['Alt', '⌥'], ['Shift', '⇧'], ['CommandOrControl', '⌘']] as const
function macAcceleratorLabel(accelerator: string): string {
  const tokens = accelerator.split('+')
  const key = tokens.pop()!
  const modifiers = MAC_MODIFIER_SYMBOLS.filter(([token]) => tokens.includes(token)).map(([, symbol]) => symbol).join('')
  return modifiers + (({ Up: '↑', Down: '↓' } as Record<string, string>)[key] ?? key)
}

export default { COMPOSER_SHORTCUTS, defaultComposerKeybindings, matchesComposerAccelerator }
