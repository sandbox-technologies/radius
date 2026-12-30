// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi, beforeAll } from 'vitest'
import { defaultComposerKeybindings } from '@inspector/chat-core/composer-keybindings'
import { T3RuntimePicker } from '../t3-picker/T3RuntimePicker'

const groups = [{ id: 'codex', label: 'Codex', options: [
  { id: 'astra', label: '6 Astra', credentialSource: 'native' }, { id: 'sol', label: '6 Sol', description: 'General purpose model' },
] }, { id: 'claude', label: 'Claude', options: [{ id: 'opus', label: 'Opus' }] }]
const effort = { value: 'medium', defaultValue: 'medium', options: [
  { id: 'low', label: 'Low' }, { id: 'medium', label: 'Medium' }, { id: 'high', label: 'High', disabled: true },
] }

describe('T3 runtime picker', () => {
  let container: HTMLDivElement, root: Root
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
    HTMLElement.prototype.scrollIntoView = vi.fn()
    localStorage.clear()
    container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  })
  afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals() })
  // The popover body is a lazily imported chunk in production (it stays out of
  // the chat page's critical bundle). Warm it once so each case can assert the
  // opened popover synchronously after its click.
  beforeAll(async () => { await import('../t3-picker/ModelPickerPopoverContent') })
  const render = async (props = {}) => act(async () => root.render(<T3RuntimePicker value="astra" groups={groups} effort={effort} {...props} />))
  const click = async (selector: string) => act(async () => {
    const target = document.querySelector<HTMLElement>(selector); expect(target).not.toBeNull(); target!.click()
  })
  const pressModelKey = async (key: string) => act(async () => {
    const input = document.querySelector<HTMLInputElement>('[aria-label="Search models"]')!
    input.focus()
    input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  })
  const expectHighlightedScroll = (label: string) => {
    const row = document.querySelector<HTMLElement>('[role="option"][data-highlighted]')!
    expect(row?.querySelector('.t3-model-row-text > span')?.textContent).toBe(label)
    const scroll = vi.mocked(HTMLElement.prototype.scrollIntoView)
    expect(scroll).toHaveBeenLastCalledWith({ block: 'nearest', inline: 'nearest' })
    expect(scroll.mock.contexts.at(-1)).toBe(row)
  }
  it('reveals keyboard highlights down and up a long list, including after reopening', async () => {
    const onChange = vi.fn()
    await render({ value: 'model-0', onChange, groups: [{ id: 'codex', label: 'Codex', options:
      Array.from({ length: 40 }, (_, index) => ({ id: `model-${index}`, label: `Model ${index}` })),
    }] })
    for (let cycle = 0; cycle < 2; cycle++) {
      await click('[aria-label="Select model"]')
      vi.mocked(HTMLElement.prototype.scrollIntoView).mockClear()
      for (let index = 0; index < 20; index++) await pressModelKey('ArrowDown')
      expectHighlightedScroll('Model 19')
      await pressModelKey('ArrowUp')
      expectHighlightedScroll('Model 18')
      expect(onChange).not.toHaveBeenCalled()
      await pressModelKey('Escape')
      expect(container.querySelector('[aria-label="Select model"]')?.getAttribute('aria-expanded')).toBe('false')
    }
  })
  it('scrolls filtered/provider rows while keeping disabled models unselectable', async () => {
    const onChange = vi.fn()
    await render({ value: 'first', onChange, groups: [
      { id: 'codex', label: 'Codex', options: [
        { id: 'first', label: 'First' }, { id: 'disabled', label: 'Disabled', disabled: true }, { id: 'last', label: 'Last' },
      ] },
      { id: 'claude', label: 'Claude', options: [{ id: 'other', label: 'Other provider' }, { id: 'other-two', label: 'Other second' }] },
    ] })
    await click('[aria-label="Select model"]')
    await pressModelKey('ArrowDown')
    expectHighlightedScroll('First')
    await pressModelKey('ArrowDown')
    // Base UI allows highlighting disabled rows so their explanation is readable.
    expectHighlightedScroll('Disabled')
    await pressModelKey('Enter')
    expect(onChange).not.toHaveBeenCalled()
    await pressModelKey('ArrowDown')
    expectHighlightedScroll('Last')
    await pressModelKey('ArrowUp')
    expectHighlightedScroll('Disabled')
    const filter = (query: string) => act(async () => {
      const input = document.querySelector<HTMLInputElement>('[aria-label="Search models"]')!
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, query)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await filter('Other')
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(2)
    await pressModelKey('ArrowDown')
    await pressModelKey('ArrowDown')
    expectHighlightedScroll('Other second')
    await pressModelKey('ArrowUp')
    expectHighlightedScroll('Other provider')
    await filter('')
    await click('[aria-label="Claude"]')
    await pressModelKey('ArrowDown')
    expectHighlightedScroll('Other second')
    await pressModelKey('ArrowUp')
    expectHighlightedScroll('Other provider')
    await pressModelKey('Enter')
    expect(onChange).toHaveBeenCalledWith('other', expect.objectContaining({ provider: 'claude' }))
  })
  it('highlights hovered rows without scrolling and resumes scrolling on keyboard navigation', async () => {
    await render()
    await click('[aria-label="Select model"]')
    await pressModelKey('ArrowDown')
    const rows = document.querySelectorAll<HTMLElement>('[role="option"]')
    const scroll = vi.mocked(HTMLElement.prototype.scrollIntoView)
    scroll.mockClear()
    await act(async () => {
      rows[1].dispatchEvent(new MouseEvent('pointermove', { bubbles: true }))
      rows[1].dispatchEvent(new MouseEvent('mousemove', { bubbles: true }))
    })
    expect(rows[1].hasAttribute('data-highlighted')).toBe(true)
    expect(scroll).not.toHaveBeenCalled()
    await pressModelKey('ArrowUp')
    expectHighlightedScroll('6 Astra')
  })
  it('shows separate model and effort controls without a slider', async () => {
    await render()
    expect(container.querySelector('[aria-label="Select model"]')).not.toBeNull()
    expect(container.querySelector('[aria-label="Reasoning effort"]')).not.toBeNull()
    expect(container.querySelector('[aria-label="Model and effort"]')).toBeNull()
    await click('[aria-label="Reasoning effort"]')
    expect(document.querySelector('input[type="range"]')).toBeNull()
    expect(document.querySelectorAll('[role="menuitemradio"]')).toHaveLength(3)
    expect(document.querySelector('[role="menuitemradio"][aria-checked="true"]')?.textContent).toContain('Medium')
    expect(document.querySelector('.t3-default-badge')?.textContent).toBe('Default')
  })
  it('selects effort and closes the menu', async () => {
    const onChange = vi.fn(); await render({ effort: { ...effort, onChange } })
    await click('[aria-label="Reasoning effort"]')
    await click('[role="menuitemradio"]')
    expect(onChange).toHaveBeenCalledWith('low')
    expect(container.querySelector('[aria-label="Reasoning effort"]')?.getAttribute('aria-expanded')).toBe('false')
  })
  it('does not select disabled effort', async () => {
    const onChange = vi.fn(); await render({ effort: { ...effort, onChange } })
    await click('[aria-label="Reasoning effort"]')
    await click('[role="menuitemradio"][data-disabled]')
    expect(onChange).not.toHaveBeenCalled()
  })
  it('filters by provider and preserves selection metadata', async () => {
    const onChange = vi.fn(); await render({ onChange })
    await click('[aria-label="Select model"]')
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(2)
    expect(document.querySelector('.t3-model-description')).toBeNull()
    await click('[aria-label="Claude"]')
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(1)
    await click('[role="option"]')
    expect(onChange).toHaveBeenCalledWith('opus', expect.objectContaining({ model: 'opus', provider: 'claude', groupId: 'claude' }))
  })
  it('favorites do not change the active model', async () => {
    const onChange = vi.fn(); await render({ onChange })
    await click('[aria-label="Select model"]')
    expect(document.querySelector<HTMLButtonElement>('[aria-label="Add 6 Sol to favorites"]')?.tabIndex).toBe(0)
    await click('[aria-label="Add 6 Sol to favorites"]')
    expect(onChange).not.toHaveBeenCalled()
    await click('[aria-label="Favorites"]')
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(1)
    expect(document.querySelector('[role="option"]')?.textContent).toContain('6 Sol')
    expect(localStorage.getItem('radius.chat.model-favorites.v1')).toContain('sol')
  })
  it('hides effort when there is only one enabled choice', async () => {
    await render({ effort: { value: 'off', options: [{ id: 'off', label: 'Off' }] } })
    expect(container.querySelector('[aria-label="Reasoning effort"]')).toBeNull()
  })
  it('does not open disabled controls', async () => {
    await render({ disabled: true }); await click('[aria-label="Select model"]')
    expect(document.querySelector('#model-selector-dropdown')).toBeNull()
  })
  it('collapses aliases, respects provider ordering, and resolves selected/default aliases', async () => {
    const onChange = vi.fn()
    await render({ value: 'auto', defaultModel: 'auto', onChange, onDefaultModelChange: vi.fn(), groups: [{
      id: 'codex', label: 'Codex', presentationPolicy: { maxPrimaryModels: 1, primaryCanonicalModelIds: ['new'] },
      options: [
        { id: 'old', label: 'Old', canonicalModelId: 'old' },
        { id: 'auto', label: 'Automatic alias', canonicalModelId: 'new', alias: true },
        { id: 'new', label: 'New', canonicalModelId: 'new' },
      ],
    }] })
    expect(container.querySelector('[aria-label="Select model"]')?.textContent).toContain('New')
    await click('[aria-label="Select model"]')
    expect([...document.querySelectorAll('[role="option"]')].map(row => row.textContent)).toEqual([expect.stringContaining('New'), expect.stringContaining('Old')])
    expect(document.querySelector<HTMLButtonElement>('.t3-model-footer button')?.disabled).toBe(true)
    expect(onChange).not.toHaveBeenCalled()
    await click('[role="option"]')
    expect(onChange).toHaveBeenCalledWith('new', expect.objectContaining({ provider: 'codex' }))
  })
  it('keeps unavailable explanations visible and blocks selection and default changes', async () => {
    const onChange = vi.fn(), onDefaultModelChange = vi.fn()
    await render({ value: 'offline', onChange, onDefaultModelChange, groups: [{ id: 'codex', label: 'Codex', options: [
      { id: 'offline', label: 'Offline', disabled: true, description: 'The harness is not registered in this session.' },
    ] }] })
    await click('[aria-label="Select model"]')
    expect(document.querySelector('[role="option"]')?.textContent).toContain('not registered')
    await click('[role="option"]')
    await click('.t3-model-footer button')
    expect(onChange).not.toHaveBeenCalled()
    expect(onDefaultModelChange).not.toHaveBeenCalled()
  })
  it('reconciles standalone favorites changed by another mounted composer', async () => {
    const other = document.createElement('div'); document.body.append(other)
    const otherRoot = createRoot(other)
    try {
      await render()
      await act(async () => otherRoot.render(<T3RuntimePicker value="astra" groups={groups} />))
      await click('[aria-label="Select model"]')
      await click('[aria-label="Add 6 Sol to favorites"]')
      await act(async () => document.querySelector<HTMLInputElement>('[aria-label="Search models"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
      await act(async () => other.querySelector<HTMLButtonElement>('[aria-label="Select model"]')!.click())
      expect(document.querySelector('[aria-label="Remove 6 Sol from favorites"]')).not.toBeNull()
      await click('[aria-label="Add 6 Astra to favorites"]')
      expect(JSON.parse(localStorage.getItem('radius.chat.model-favorites.v1')!)).toHaveLength(2)
    } finally { await act(async () => otherRoot.unmount()); other.remove() }
  })
  it('uses host favorites, preserves alias stars, and reports failed writes', async () => {
    const onChange = vi.fn().mockRejectedValue(new Error('offline'))
    const key = JSON.stringify(['codex', 'auto', null])
    await render({ value: 'new', favorites: { keys: [key], ready: true, onChange }, groups: [{ id: 'codex', label: 'Codex', options: [
      { id: 'auto', label: 'Auto', canonicalModelId: 'new', alias: true },
      { id: 'new', label: 'New', canonicalModelId: 'new' },
    ] }] })
    await click('[aria-label="Select model"]')
    await click('[aria-label="Favorites"]')
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(1)
    await click('[aria-label="Remove New from favorites"]')
    expect(onChange).toHaveBeenCalledWith(key, false)
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('Could not save')
    expect(localStorage.getItem('radius.chat.model-favorites.v1')).toBeNull()
  })

  it('closes on Escape from a focused favorite and returns focus', async () => {
    const onModelSelected = vi.fn(); await render({ onModelSelected })
    await click('[aria-label="Select model"]')
    const favorite = document.querySelector<HTMLButtonElement>('.t3-favorite-button')!
    await act(async () => { favorite.focus(); favorite.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    expect(container.querySelector('[aria-label="Select model"]')?.getAttribute('aria-expanded')).toBe('false')
    expect(onModelSelected).toHaveBeenCalled()
  })
  it('switches providers and selects numbered results without mouse or bare-number interception', async () => {
    const onChange = vi.fn(); await render({ onChange, keybindings: defaultComposerKeybindings(true) })
    await click('[aria-label="Select model"]')
    const press = async (init: KeyboardEventInit) => act(async () => { const input = document.querySelector<HTMLInputElement>('[aria-label="Search models"]')!; input.focus(); input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })) })
    await press({ key: 'ArrowDown', metaKey: true, shiftKey: true })
    expect(document.querySelector('[role="option"]')?.textContent).toContain('Opus')
    await press({ key: '1', code: 'Digit1' })
    expect(onChange).not.toHaveBeenCalled()
    await press({ key: '¡', code: 'Digit1', altKey: true })
    expect(onChange).toHaveBeenCalledWith('opus', expect.objectContaining({ provider: 'claude' }))
  })
  it('honors remapping and unbinding instead of also firing the defaults', async () => {
    const defaults = defaultComposerKeybindings(true)
    const keybindings = { ...defaults, label: () => 'F8', matches: (event: KeyboardEvent, action: string) => action === 'model-picker' && event.key === 'F8' }
    await render({ keybindings })
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Select model"]')!.focus())
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain('F8')
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', metaKey: true, bubbles: true, cancelable: true })))
    expect(container.querySelector('[aria-label="Select model"]')?.getAttribute('aria-expanded')).toBe('false')
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'F8', bubbles: true, cancelable: true })))
    expect(container.querySelector('[aria-label="Select model"]')?.getAttribute('aria-expanded')).toBe('true')
  })

  it('visits disconnected providers and replaces their models with a connect action', async () => {
    const onChange = vi.fn(), onOpenSettings = vi.fn()
    const disconnected = [groups[0], { ...groups[1], connected: false, options: groups[1].options.map(option => ({ ...option, disabled: true })) }]
    await render({ groups: disconnected, onChange, onOpenSettings, keybindings: defaultComposerKeybindings(true) })
    await click('[aria-label="Select model"]')
    await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', metaKey: true, shiftKey: true, bubbles: true, cancelable: true })))
    expect(document.querySelector('[aria-label="Claude"]')?.getAttribute('aria-pressed')).toBe('true')
    expect(document.querySelector('[role="option"]')).toBeNull()
    expect(document.querySelector('[aria-label="Search models"]')).toBeNull()
    const connect = document.querySelector<HTMLButtonElement>('.t3-provider-connect button')!
    expect(connect.textContent).toBe('Connect Claude')
    expect(document.activeElement).toBe(connect)
    await act(async () => connect.dispatchEvent(new KeyboardEvent('keydown', { key: '1', code: 'Digit1', altKey: true, bubbles: true, cancelable: true })))
    expect(onChange).not.toHaveBeenCalled()
    await click('.t3-provider-connect button')
    expect(onOpenSettings).toHaveBeenCalledOnce()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('connects a disconnected provider in place instead of opening settings when the host can', async () => {
    const onOpenSettings = vi.fn(), onConnectProvider = vi.fn()
    await render({ groups: [groups[0], { ...groups[1], connected: false }], onOpenSettings, onConnectProvider })
    await click('[aria-label="Select model"]')
    await click('[aria-label="Claude"]')
    await click('.t3-provider-connect button')
    expect(onConnectProvider).toHaveBeenCalledWith('claude')
    expect(onOpenSettings).not.toHaveBeenCalled()
    expect(container.querySelector('[aria-label="Select model"]')?.getAttribute('aria-expanded')).toBe('false')
  })

  it('keeps disconnected provider icons clickable and restores the model list on connection', async () => {
    await render({ groups: [groups[0], { ...groups[1], connected: false }] })
    await click('[aria-label="Select model"]')
    await click('[aria-label="Claude"]')
    expect(document.querySelector('.t3-provider-connect')).not.toBeNull()
    await render()
    expect(document.querySelector('.t3-provider-connect')).toBeNull()
    expect(document.querySelector('[role="option"]')?.textContent).toContain('Opus')
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Search models')
  })

  const isOpen = () => container.querySelector('[aria-label="Select model"]')?.getAttribute('aria-expanded') === 'true'

  it('opens when the host bumps openRequest', async () => {
    await render({ openRequest: 0 })
    expect(isOpen()).toBe(false)
    await render({ openRequest: 1 })
    expect(isOpen()).toBe(true)
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Search models')
  })

  it('does not open for the openRequest value it mounts with', async () => {
    await render({ openRequest: 3 })
    expect(isOpen()).toBe(false)
    await render({ openRequest: 3, value: 'sol' })
    expect(isOpen()).toBe(false)
  })

  it('ignores openRequest while disabled', async () => {
    await render({ openRequest: 0, disabled: true })
    await render({ openRequest: 1, disabled: true })
    expect(isOpen()).toBe(false)
  })

  it('stays open when a click outside the picker is what bumps openRequest', async () => {
    // The popover closes on an outside mouse click. The click that asks it to
    // open (for example "Choose model" in an error banner) must not close it.
    const Host = () => {
      const [request, setRequest] = React.useState(0)
      return <>
        <button type="button" id="choose-model" onClick={() => setRequest(value => value + 1)}>Choose model</button>
        <button type="button" id="elsewhere">Elsewhere</button>
        <T3RuntimePicker value="astra" groups={groups} effort={effort} openRequest={request} />
      </>
    }
    await act(async () => root.render(<Host />))
    const press = async (selector: string) => act(async () => {
      const target = document.querySelector<HTMLElement>(selector)!
      const Pointer = window.PointerEvent ?? MouseEvent
      const init = { bubbles: true, cancelable: true, composed: true, button: 0, pointerType: 'mouse' }
      target.dispatchEvent(new Pointer('pointerdown', init)); target.dispatchEvent(new MouseEvent('mousedown', init))
      target.dispatchEvent(new Pointer('pointerup', init)); target.dispatchEvent(new MouseEvent('mouseup', init))
      target.dispatchEvent(new MouseEvent('click', init))
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    await press('#choose-model')
    expect(isOpen()).toBe(true)
    // Control: the same press elsewhere does close it, so the check above means something.
    await press('#elsewhere')
    expect(isOpen()).toBe(false)
  })
})
