// Visibility and W3C accessible-name/description helper logic adapted from
// Microsoft Playwright (Apache License, Version 2.0; Copyright (c) Microsoft Corporation),
// modified for Radius Browser's isolated-world harness.
// See radius/resources/licenses/Playwright-Apache-2.0.txt and THIRD_PARTY_NOTICES.md.

import { readElementText, captureLocatorSource, ELEMENT_TEXT_READER_SOURCE, LOCATOR_SOURCE_SCRIPT } from './text-capture.ts'
import { axTreeDiff, AX_TREE_DIFF_SOURCE } from './ax-tree-diff.ts'

export const RADIUS_WORLD_NAME = 'RadiusBrowserHarness'
export const RADIUS_HELPER_KEY = '__radiusBrowserHarness'

const browserPageHelperFactory = (readText = readElementText, captureSource = captureLocatorSource, diffAxTree = axTreeDiff) => {
  type LocatorDescriptor = {
    documentToken?: string
    expectedText?: string
    kind: 'css' | 'text' | 'role' | 'label' | 'placeholder' | 'testid' | 'alttext' | 'title' | 'ref'
    value: string
    valuePattern?: string
    exact?: boolean
    name?: string
    namePattern?: string
    hasText?: string
    index?: number
    frameSelectors?: string[]
    base?: LocatorDescriptor
    checked?: boolean
    pressed?: boolean
    expanded?: boolean
    selected?: boolean
    disabled?: boolean
    level?: number
    visible?: boolean
    has?: LocatorDescriptor
    /** getByRole only: also match elements hidden for ARIA (Playwright's includeHidden). */
    includeHidden?: boolean
  }

  type TextMatcher = {
    kind: 'text' | 'regex'
    value?: string
    source?: string
    flags?: string
  }

  const sensitivePattern = /(password|passcode|token|secret|api[-_ ]?key|otp|auth|credential|session|cookie|csrf)/i
  const clean = (value: unknown, limit = 10_000) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, limit)
  const escapeCss = (value: string) => {
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value)
    return value.replace(/["\\]/g, '\\$&')
  }
  // Lowercase + strip combining diacritics + collapse whitespace, so getByRole/
  // getByText name matching is accent-insensitive ("Café" matches "cafe") and
  // the agent does not need a regex for international names.
  const foldText = (value: string) => clean(value).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  // Locator filters test one expected value against every candidate element,
  // so fold it once per filter instead of once per element.
  const textMatcherFor = (expected: string, exact?: boolean) => {
    const normalizedExpected = foldText(expected)
    return (actual: string) => {
      const normalizedActual = foldText(actual)
      return exact ? normalizedActual === normalizedExpected : normalizedActual.includes(normalizedExpected)
    }
  }
  const matchesText = (actual: string, expected: string, exact?: boolean) => textMatcherFor(expected, exact)(actual)
  // Same reason for patterns: compile each (flags, source) once per helper
  // instance; null records an invalid pattern. Caller-supplied flags may carry
  // g/y, so reset lastIndex before each test to behave like a fresh RegExp.
  const regexCache = new Map<string, RegExp | null>()
  const cachedRegex = (source: string, flags: string): RegExp | null => {
    const key = `${flags}\0${source}`
    let regex = regexCache.get(key)
    if (regex === undefined) {
      try {
        regex = new RegExp(source, flags)
      } catch {
        regex = null
      }
      if (regexCache.size >= 256) regexCache.clear()
      regexCache.set(key, regex)
    }
    return regex
  }
  const matchesPattern = (actual: string, pattern: string) => {
    try {
      const regex = cachedRegex(pattern, 'i')
      if (!regex) return matchesText(actual, pattern)
      return regex.test(clean(actual))
    } catch {
      return matchesText(actual, pattern)
    }
  }
  const patternMatcherFor = (pattern: string) => (actual: string) => matchesPattern(actual, pattern)
  const descriptorValueMatcher = (descriptor: LocatorDescriptor) => (
    descriptor.valuePattern ? patternMatcherFor(descriptor.valuePattern) : textMatcherFor(descriptor.value, descriptor.exact)
  )
  const matchesMatcher = (actual: string, matcher: TextMatcher): boolean => {
    const normalized = clean(actual)
    if (matcher.kind === 'regex') {
      try {
        const regex = cachedRegex(matcher.source || '', matcher.flags || 'i')
        if (!regex) return normalized.toLowerCase().includes(clean(matcher.source).toLowerCase())
        regex.lastIndex = 0
        return regex.test(normalized)
      } catch {
        return normalized.toLowerCase().includes(clean(matcher.source).toLowerCase())
      }
    }
    return normalized.toLowerCase().includes(clean(matcher.value).toLowerCase())
  }
  const renderedTextFor = (node: Element) => clean((node as HTMLElement).innerText || node.textContent || '')
  // --- Playwright-parity visibility (ported from the injected selector engine:
  // gt / Rr / W / Lr). Handles checkVisibility(), display:contents recursion,
  // visible text nodes, and collapsed <details>. This backs both
  // resolveActionTarget's visible-match disambiguation (fewer false strict-mode
  // violations) and performLocatorPrep's actionability gate. ---
  const tagNameOf = (node: Element) => (typeof node.tagName === 'string' ? node.tagName.toUpperCase() : '')
  const computedStyleOf = (node: Element) => {
    const view = node.ownerDocument && node.ownerDocument.defaultView
    return view ? view.getComputedStyle(node) : null
  }
  const textNodeHasBox = (node: Node) => {
    const doc = node.ownerDocument
    if (!doc) return false
    const range = doc.createRange()
    range.selectNode(node)
    const rect = range.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0
  }
  const passesStyleVisibility = (node: Element, style: CSSStyleDeclaration) => {
    const checkVisibility = (node as Element & { checkVisibility?: () => boolean }).checkVisibility
    if (typeof checkVisibility === 'function') {
      if (!checkVisibility.call(node)) return false
    } else {
      const details = node.closest('details,summary')
      if (details && details !== node && details.nodeName === 'DETAILS' && !(details as HTMLDetailsElement).open) return false
    }
    return style.visibility === 'visible'
  }
  const computeVisible = (node: Element): boolean => {
    const style = computedStyleOf(node)
    if (!style) return true
    if (style.display === 'contents') {
      for (let child = node.firstChild; child; child = child.nextSibling) {
        if (child.nodeType === 1 && computeVisible(child as Element)) return true
        if (child.nodeType === 3 && textNodeHasBox(child)) return true
      }
      return false
    }
    if (!passesStyleVisibility(node, style)) return false
    const rect = node.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0
  }
  const isVisible = (node: Element) => computeVisible(node)
  // Playwright's getByRole default: skip elements the accessibility tree drops
  // (display:none / visibility:hidden / closed <details> / aria-hidden subtree).
  // Deliberately NOT a bounding-box test — a visually-hidden 1px checkbox input
  // is still in the tree and must stay matchable (its label is the surface).
  const isHiddenForAria = (node: Element): boolean => {
    if (node.closest('[aria-hidden="true"]')) return true
    const style = computedStyleOf(node)
    if (!style) return false
    if (style.display === 'none') return true
    return !passesStyleVisibility(node, style)
  }
  // --- Composed-tree geometry (shadow DOM aware) ---
  // `document.elementFromPoint` stops at a shadow host and `Node.contains` does
  // not cross shadow boundaries, so a hit test built on them reports every web
  // component as intercepting its own children (Stencil/Lit "hydrated" hosts
  // were the top interceptors in the Sep 26 2026 benchmark). Walk into open
  // shadow roots for the hit and climb slots/hosts for containment.
  // Realm-safe element check: nodes owned by a same-origin iframe document are
  // instances of THAT window's Element, so `instanceof Element` from the top
  // frame's isolated world is false for them — which turned every in-frame hit
  // into "no element is hit".
  const isElementNode = (value: unknown): value is Element => (
    Boolean(value) && typeof value === 'object' && (value as Node).nodeType === 1
  )
  const composedParentOf = (node: Element): Element | null => {
    const slot = (node as Element & { assignedSlot?: Element | null }).assignedSlot
    if (slot) return slot
    if (node.parentElement) return node.parentElement
    const root = node.getRootNode()
    const host = (root as ShadowRoot & { host?: Element }).host
    return isElementNode(host) ? host : null
  }
  const composedContains = (ancestor: Element, node: Element | null): boolean => {
    let current: Element | null = node
    for (let depth = 0; current && depth < 256; depth += 1) {
      if (current === ancestor) return true
      current = composedParentOf(current)
    }
    return false
  }
  const deepElementFromPoint = (doc: Document, x: number, y: number): Element | null => {
    let root: Document | ShadowRoot = doc
    let hit: Element | null = null
    for (let depth = 0; depth < 32; depth += 1) {
      const candidate = root.elementFromPoint(x, y)
      if (!isElementNode(candidate) || candidate === hit) break
      hit = candidate
      const shadow = (candidate as Element & { shadowRoot?: ShadowRoot | null }).shadowRoot
      if (!shadow || typeof shadow.elementFromPoint !== 'function') break
      root = shadow
    }
    return hit
  }
  const viewportSizeOf = (doc: Document) => {
    const view = doc.defaultView
    return {
      width: Math.max(0, (view && view.innerWidth) || doc.documentElement.clientWidth || 0),
      height: Math.max(0, (view && view.innerHeight) || doc.documentElement.clientHeight || 0),
    }
  }
  // Click point = centre of the largest rendered fragment that is inside the
  // viewport (Playwright: content quads ∩ viewport), in the element's own
  // frame coordinates. Null when nothing of the element is on screen. The
  // bounding-box centre is wrong for wrapped inline links (centre falls in the
  // gap between lines) and for partially scrolled elements (centre off screen
  // → "no element is hit").
  const visibleLocalPointFor = (node: Element): { x: number; y: number } | null => {
    const viewport = viewportSizeOf(node.ownerDocument)
    const rects = typeof node.getClientRects === 'function' ? Array.from(node.getClientRects()) : []
    const candidates = rects.length ? rects : [node.getBoundingClientRect()]
    let best: { x: number; y: number; area: number } | null = null
    for (const rect of candidates) {
      const left = Math.max(rect.left, 0)
      const top = Math.max(rect.top, 0)
      const right = Math.min(rect.right, viewport.width)
      const bottom = Math.min(rect.bottom, viewport.height)
      const width = right - left
      const height = bottom - top
      if (width <= 0 || height <= 0) continue
      const area = width * height
      if (!best || area > best.area) best = { x: left + width / 2, y: top + height / 2, area }
    }
    return best ? { x: best.x, y: best.y } : null
  }
  // Native label associations of a control (for/id, wrapping, `labels`), used
  // both for the label-as-pointer-surface fallback and hit acceptance.
  const labelsOf = (node: Element): Element[] => {
    const labels: Element[] = []
    const list = (node as HTMLInputElement).labels
    if (list) labels.push(...Array.from(list))
    const id = node.getAttribute('id')
    if (id) {
      for (const label of Array.from(node.ownerDocument.querySelectorAll(`label[for="${escapeCss(id)}"]`))) {
        if (!labels.includes(label)) labels.push(label)
      }
    }
    const wrapping = node.closest('label')
    if (wrapping && wrapping !== node && !labels.includes(wrapping)) labels.push(wrapping)
    return labels
  }
  // Associated label text for getByLabel matching and form inventories — native
  // <label> associations only (distinct from the full accessible name below).
  const labelTextFor = (node: Element) => {
    const labeled = node as HTMLInputElement
    const labels = labeled.labels
      ? Array.from(labeled.labels).map((label) => clean(label.textContent)).filter(Boolean)
      : []
    const id = node.getAttribute('id')
    if (id) {
      const explicit = document.querySelector(`label[for="${escapeCss(id)}"]`)
      if (explicit) labels.push(clean(explicit.textContent))
    }
    return labels.join(' ')
  }
  // Elements getByLabel considers (Playwright parity: labelled form controls,
  // plus anything carrying aria-label / aria-labelledby).
  const LABELLABLE_SELECTOR = 'input, textarea, select, button, output, meter, progress, [contenteditable="true"], [aria-label], [aria-labelledby]'
  // All label-like texts of a node, in Playwright's order: native <label>
  // associations, aria-labelledby text, aria-label. Placeholders are excluded.
  const labelMatchTextsFor = (node: Element): string[] => {
    const texts: string[] = []
    const native = labelTextFor(node)
    if (native) texts.push(native)
    const labelledBy = node.getAttribute('aria-labelledby')
    if (labelledBy) {
      const joined = labelledBy.split(/\s+/).filter(Boolean).map((id) => {
        const target = node.ownerDocument.getElementById(id)
        return target ? clean(target.textContent || '') : ''
      }).filter(Boolean).join(' ')
      if (joined) texts.push(joined)
    }
    const ariaLabel = clean(node.getAttribute('aria-label') || '')
    if (ariaLabel) texts.push(ariaLabel)
    return texts
  }
  // === ARIA role + accessible name (W3C accname), ported from the injected
  // selector engine (Dn/Mr/Fn/k for roles; V and its helpers for names). Powers
  // getByRole(name) / getByText matching. The single omitted tail vs the
  // reference is CSS ::before/::after content routed through attr()/counters —
  // plain string `content` is included; those exotic token cases are not. ===
  type NameContext = {
    includeHidden?: boolean
    visited: Set<Element>
    embeddedInLabel?: { element: Element; hidden: boolean }
    embeddedInLabelledBy?: { element: Element; hidden: boolean }
    embeddedInDescribedBy?: { element: Element; hidden: boolean }
    embeddedInNativeTextAlternative?: { element: Element; hidden: boolean }
    embeddedInTargetElement?: 'self' | 'descendant'
  }
  const parentOrShadowHost = (node: Element): Element | null => {
    if (node.parentElement) return node.parentElement
    const parent = node.parentNode as (Node & { host?: Element }) | null
    if (parent && parent.nodeType === 11 && parent.host) return parent.host
    return null
  }
  const topmostInTree = (node: Element): Element | null => {
    let current: Element = node
    while (current.parentElement) current = current.parentElement
    return parentOrShadowHost(current)
  }
  const closestAcrossShadow = (node: Element | null, selector: string): Element | null => {
    let current = node
    while (current) {
      const found = current.closest(selector)
      if (found) return found
      current = topmostInTree(current)
    }
    return null
  }
  const idRefElements = (node: Element, ids: string | null): Element[] => {
    if (!ids) return []
    const root = node.getRootNode() as ParentNode & { querySelector?: (s: string) => Element | null }
    if (!root || typeof root.querySelector !== 'function') return []
    const result: Element[] = []
    for (const id of ids.split(/\s+/).filter(Boolean)) {
      try {
        const found = root.querySelector('#' + escapeCss(id))
        if (found && !result.includes(found)) result.push(found)
      } catch {
        // invalid id token — skip
      }
    }
    return result
  }
  // Descendants of `root` in accessible-tree order, including elements pulled
  // in via `aria-owns` (which the accname spec treats as children even though
  // they are not DOM descendants). Mirrors Playwright's owned-element walk used
  // when naming a custom combobox/listbox from its selected option.
  const ownedElementsDeep = (root: Element): Element[] => {
    const out: Element[] = []
    const seen = new Set<Element>()
    const walk = (element: Element): void => {
      for (const child of Array.from(element.children)) {
        if (seen.has(child)) continue
        seen.add(child)
        out.push(child)
        walk(child)
      }
      for (const owned of idRefElements(element, element.getAttribute('aria-owns'))) {
        if (seen.has(owned)) continue
        seen.add(owned)
        out.push(owned)
        walk(owned)
      }
    }
    walk(root)
    return out
  }
  const ariaLabelledByElements = (node: Element): Element[] | null => {
    const value = node.getAttribute('aria-labelledby')
    if (value === null) return null
    const elements = idRefElements(node, value)
    return elements.length ? elements : null
  }
  const trimFlat = (value: string) => value.trim()
  const normalizeName = (value: string) => value
    .split(' ')
    .map((part) => part.replace(/\r\n/g, '\n').replace(/[\u200b\u00ad]/g, '').replace(/\s\s*/g, ' '))
    .join(' ')
    .trim()
  const isNotRenderedTag = (node: Element) => ['STYLE', 'SCRIPT', 'NOSCRIPT', 'TEMPLATE'].includes(tagNameOf(node))
  const isAncestorHiddenForName = (node: Element): boolean => {
    const host = node.parentElement as (Element & { shadowRoot?: ShadowRoot | null }) | null
    if (host && host.shadowRoot && !(node as Element & { assignedSlot?: unknown }).assignedSlot) return true
    const style = computedStyleOf(node)
    if (!style || style.display === 'none' || (node.getAttribute('aria-hidden') || '').toLowerCase() === 'true') return true
    const parent = parentOrShadowHost(node)
    return parent ? isAncestorHiddenForName(parent) : false
  }
  const isHiddenForName = (node: Element): boolean => {
    if (isNotRenderedTag(node)) return true
    const style = computedStyleOf(node)
    const isSlot = node.nodeName === 'SLOT'
    if (style && style.display === 'contents' && !isSlot) {
      for (let child = node.firstChild; child; child = child.nextSibling) {
        if (child.nodeType === 1 && !isHiddenForName(child as Element)) return false
        if (child.nodeType === 3 && textNodeHasBox(child)) return false
      }
      return true
    }
    const isOption = node.nodeName === 'OPTION' && !!node.closest('select')
    if (!isOption && !isSlot && style && !passesStyleVisibility(node, style)) return true
    return isAncestorHiddenForName(node)
  }
  const VALID_ROLES = new Set(['alert', 'alertdialog', 'application', 'article', 'banner', 'blockquote', 'button', 'caption', 'cell', 'checkbox', 'code', 'columnheader', 'combobox', 'complementary', 'contentinfo', 'definition', 'deletion', 'dialog', 'directory', 'document', 'emphasis', 'feed', 'figure', 'form', 'generic', 'grid', 'gridcell', 'group', 'heading', 'img', 'insertion', 'link', 'list', 'listbox', 'listitem', 'log', 'main', 'mark', 'marquee', 'math', 'meter', 'menu', 'menubar', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'navigation', 'none', 'note', 'option', 'paragraph', 'presentation', 'progressbar', 'radio', 'radiogroup', 'region', 'row', 'rowgroup', 'rowheader', 'scrollbar', 'search', 'searchbox', 'separator', 'slider', 'spinbutton', 'status', 'strong', 'subscript', 'superscript', 'switch', 'tab', 'table', 'tablist', 'tabpanel', 'term', 'textbox', 'time', 'timer', 'toolbar', 'tooltip', 'tree', 'treegrid', 'treeitem'])
  const NAME_OR_DESCRIPTION_ATTRS: Array<[string, string[] | undefined]> = [
    ['aria-atomic', undefined], ['aria-busy', undefined], ['aria-controls', undefined], ['aria-current', undefined],
    ['aria-describedby', undefined], ['aria-details', undefined], ['aria-dropeffect', undefined], ['aria-flowto', undefined],
    ['aria-grabbed', undefined], ['aria-hidden', undefined], ['aria-keyshortcuts', undefined],
    ['aria-label', ['caption', 'code', 'deletion', 'emphasis', 'generic', 'insertion', 'paragraph', 'presentation', 'strong', 'subscript', 'superscript']],
    ['aria-labelledby', ['caption', 'code', 'deletion', 'emphasis', 'generic', 'insertion', 'paragraph', 'presentation', 'strong', 'subscript', 'superscript']],
    ['aria-live', undefined], ['aria-owns', undefined], ['aria-relevant', undefined], ['aria-roledescription', ['generic']],
  ]
  const hasGlobalAriaAttribute = (node: Element, role: string) => NAME_OR_DESCRIPTION_ATTRS.some(
    ([attr, except]) => !(except && except.includes(role)) && node.hasAttribute(attr),
  )
  const hasTabIndex = (node: Element) => !Number.isNaN(Number(String(node.getAttribute('tabindex'))))
  const isNativelyFocusable = (node: Element) => {
    const tag = tagNameOf(node)
    if (['BUTTON', 'DETAILS', 'SELECT', 'TEXTAREA'].includes(tag)) return true
    if (tag === 'A' || tag === 'AREA') return node.hasAttribute('href')
    if (tag === 'INPUT') return !(node as HTMLInputElement).hidden
    return false
  }
  const isFocusable = (node: Element) => !nativeDisabled(node) && (isNativelyFocusable(node) || hasTabIndex(node))
  const hasPresentationConflict = (node: Element, role: string | null) => hasGlobalAriaAttribute(node, role || '') || isFocusable(node)
  const hasNameAttr = (node: Element) => node.hasAttribute('aria-label') || node.hasAttribute('aria-labelledby')
  const LANDMARK_OR_REGION = 'article:not([role]), aside:not([role]), main:not([role]), nav:not([role]), section:not([role]), [role=article], [role=complementary], [role=main], [role=navigation], [role=region]'
  const INPUT_TYPE_ROLE: Record<string, string> = { button: 'button', checkbox: 'checkbox', image: 'button', number: 'spinbutton', radio: 'radio', range: 'slider', reset: 'button', submit: 'button' }
  const isTh = (node: Element | null) => !!node && tagNameOf(node) === 'TH'
  const isNonEmptyTd = (node: Element | null) => !!node && tagNameOf(node) === 'TD' && (!!(node.textContent || '').trim() || node.children.length > 0)
  const IMPLICIT_ROLE_BY_TAG: Record<string, (node: Element) => string | null> = {
    A: (node) => (node.hasAttribute('href') ? 'link' : null),
    AREA: (node) => (node.hasAttribute('href') ? 'link' : null),
    ARTICLE: () => 'article', ASIDE: () => 'complementary', BLOCKQUOTE: () => 'blockquote', BUTTON: () => 'button',
    CAPTION: () => 'caption', CODE: () => 'code', DATALIST: () => 'listbox', DD: () => 'definition', DEL: () => 'deletion',
    DETAILS: () => 'group', DFN: () => 'term', DIALOG: () => 'dialog', DT: () => 'term', EM: () => 'emphasis',
    FIELDSET: () => 'group', FIGURE: () => 'figure',
    FOOTER: (node) => (closestAcrossShadow(node, LANDMARK_OR_REGION) ? null : 'contentinfo'),
    FORM: (node) => (hasNameAttr(node) ? 'form' : null),
    H1: () => 'heading', H2: () => 'heading', H3: () => 'heading', H4: () => 'heading', H5: () => 'heading', H6: () => 'heading',
    HEADER: (node) => (closestAcrossShadow(node, LANDMARK_OR_REGION) ? null : 'banner'),
    HR: () => 'separator', HTML: () => 'document',
    IMG: (node) => (node.getAttribute('alt') === '' && !node.getAttribute('title') && !hasGlobalAriaAttribute(node, '') && !hasTabIndex(node) ? 'presentation' : 'img'),
    INPUT: (node) => {
      const type = (node as HTMLInputElement).type.toLowerCase()
      if (type === 'search') return node.hasAttribute('list') ? 'combobox' : 'searchbox'
      if (['email', 'tel', 'text', 'url', ''].includes(type)) {
        const list = idRefElements(node, node.getAttribute('list'))[0]
        return list && tagNameOf(list) === 'DATALIST' ? 'combobox' : 'textbox'
      }
      if (type === 'hidden') return null
      if (type === 'file') return 'button'
      return INPUT_TYPE_ROLE[type] || 'textbox'
    },
    INS: () => 'insertion', LI: () => 'listitem', MAIN: () => 'main', MARK: () => 'mark', MATH: () => 'math',
    MENU: () => 'list', METER: () => 'meter', NAV: () => 'navigation', OL: () => 'list', OPTGROUP: () => 'group',
    OPTION: () => 'option', OUTPUT: () => 'status', P: () => 'paragraph', PROGRESS: () => 'progressbar', SEARCH: () => 'search',
    SECTION: (node) => (hasNameAttr(node) ? 'region' : null),
    SELECT: (node) => (node.hasAttribute('multiple') || (node as HTMLSelectElement).size > 1 ? 'listbox' : 'combobox'),
    STRONG: () => 'strong', SUB: () => 'subscript', SUP: () => 'superscript', SVG: () => 'img', TABLE: () => 'table',
    TBODY: () => 'rowgroup',
    TD: (node) => {
      const table = closestAcrossShadow(node, 'table')
      const role = table ? explicitRole(table) : ''
      return role === 'grid' || role === 'treegrid' ? 'gridcell' : 'cell'
    },
    TEXTAREA: () => 'textbox', TFOOT: () => 'rowgroup',
    TH: (node) => {
      const scope = node.getAttribute('scope')
      if (scope === 'col' || scope === 'colgroup') return 'columnheader'
      if (scope === 'row' || scope === 'rowgroup') return 'rowheader'
      const next = node.nextElementSibling
      const prev = node.previousElementSibling
      const row = node.parentElement && tagNameOf(node.parentElement) === 'TR' ? node.parentElement : undefined
      if (!next && !prev) {
        if (row) {
          const table = closestAcrossShadow(row, 'table') as HTMLTableElement | null
          if (table && table.rows.length <= 1) return null
        }
        return 'columnheader'
      }
      return isTh(next) && isTh(prev) ? 'columnheader' : isNonEmptyTd(next) || isNonEmptyTd(prev) ? 'rowheader' : 'columnheader'
    },
    THEAD: () => 'rowgroup', TIME: () => 'time', TR: () => 'row', UL: () => 'list',
  }
  const REQUIRED_CONTEXT: Record<string, string[]> = {
    DD: ['DL', 'DIV'], DIV: ['DL'], DT: ['DL', 'DIV'], LI: ['OL', 'UL'], TBODY: ['TABLE'], TD: ['TR'],
    TFOOT: ['TABLE'], TH: ['TR'], THEAD: ['TABLE'], TR: ['THEAD', 'TBODY', 'TFOOT', 'TABLE'],
  }
  const explicitRole = (node: Element): string | null => (node.getAttribute('role') || '')
    .split(' ').map((token) => token.trim()).find((token) => VALID_ROLES.has(token)) || null
  const implicitRole = (node: Element): string | null => {
    const compute = IMPLICIT_ROLE_BY_TAG[tagNameOf(node)]
    const role = (compute ? compute(node) : null) || ''
    if (!role) return null
    let current: Element | null = node
    while (current) {
      const parent = parentOrShadowHost(current)
      const required = REQUIRED_CONTEXT[tagNameOf(current)]
      if (!required || !parent || !required.includes(tagNameOf(parent))) break
      const parentExplicit = explicitRole(parent)
      if ((parentExplicit === 'none' || parentExplicit === 'presentation') && !hasPresentationConflict(parent, parentExplicit)) return parentExplicit
      current = parent
    }
    return role
  }
  const ariaRole = (node: Element): string => {
    const explicit = explicitRole(node)
    if (!explicit) return implicitRole(node) || ''
    if (explicit === 'none' || explicit === 'presentation') {
      const implicit = implicitRole(node)
      if (hasPresentationConflict(node, implicit)) return implicit || ''
    }
    return explicit
  }
  const roleFor = (node: Element) => ariaRole(node)
  const NAME_FROM_CONTENT_ROLES = new Set(['button', 'cell', 'checkbox', 'columnheader', 'gridcell', 'heading', 'link', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'radio', 'row', 'rowheader', 'switch', 'tab', 'tooltip', 'treeitem'])
  const NAME_FROM_CONTENT_DESCENDANT = new Set(['', 'caption', 'code', 'contentinfo', 'definition', 'deletion', 'emphasis', 'insertion', 'list', 'listitem', 'mark', 'none', 'paragraph', 'presentation', 'region', 'row', 'rowgroup', 'section', 'strong', 'subscript', 'superscript', 'table', 'term', 'time'])
  const allowsNameFromContent = (role: string, asDescendant: boolean) => NAME_FROM_CONTENT_ROLES.has(role) || (asDescendant && NAME_FROM_CONTENT_DESCENDANT.has(role))
  const pseudoElementContent = (node: Element, pseudo: '::before' | '::after') => {
    const view = node.ownerDocument && node.ownerDocument.defaultView
    if (!view) return ''
    const style = view.getComputedStyle(node, pseudo)
    const content = style.content
    if (!content || content === 'none' || content === 'normal') return ''
    if (style.display === 'none' || style.visibility === 'hidden') return ''
    const match = content.match(/^["'](.*)["']$/s)
    return match ? match[1] : ''
  }
  const labelsToName = (labels: ArrayLike<Element>, context: NameContext) => Array.from(labels).map((label) => computeAccessibleName(label, {
    ...context,
    embeddedInLabel: { element: label, hidden: isHiddenForName(label) },
    embeddedInNativeTextAlternative: undefined,
    embeddedInLabelledBy: undefined,
    embeddedInDescribedBy: undefined,
    embeddedInTargetElement: undefined,
  })).filter(Boolean).join(' ')
  const nameFromContents = (node: Element, context: NameContext): string => {
    const parts: string[] = []
    const visit = (child: Node, skipSlotted: boolean) => {
      if (skipSlotted && (child as Element & { assignedSlot?: unknown }).assignedSlot) return
      if (child.nodeType === 1) {
        const style = computedStyleOf(child as Element)
        const display = (style && style.display) || 'inline'
        let name = computeAccessibleName(child as Element, context)
        if (display !== 'inline' || child.nodeName === 'BR') name = ' ' + name + ' '
        parts.push(name)
      } else if (child.nodeType === 3) {
        parts.push(child.textContent || '')
      }
    }
    parts.push(pseudoElementContent(node, '::before'))
    const slot = node as Element & { assignedNodes?: () => Node[] }
    const assigned = node.nodeName === 'SLOT' && typeof slot.assignedNodes === 'function' ? slot.assignedNodes() : []
    if (assigned.length) {
      for (const child of assigned) visit(child, false)
    } else {
      for (let child = node.firstChild; child; child = child.nextSibling) visit(child, true)
      const shadow = (node as Element & { shadowRoot?: ShadowRoot | null }).shadowRoot
      if (shadow) for (let child = shadow.firstChild; child; child = child.nextSibling) visit(child, true)
      for (const owned of idRefElements(node, node.getAttribute('aria-owns'))) visit(owned, true)
    }
    parts.push(pseudoElementContent(node, '::after'))
    return parts.join('')
  }
  const computeAccessibleName = (node: Element, context: NameContext): string => {
    if (context.visited.has(node)) return ''
    const descendantContext: NameContext = {
      ...context,
      embeddedInTargetElement: context.embeddedInTargetElement === 'self' ? 'descendant' : context.embeddedInTargetElement,
    }
    if (!context.includeHidden) {
      const embeddedHidden = !!context.embeddedInLabelledBy?.hidden || !!context.embeddedInDescribedBy?.hidden ||
        !!context.embeddedInNativeTextAlternative?.hidden || !!context.embeddedInLabel?.hidden
      if (isNotRenderedTag(node) || (!embeddedHidden && isHiddenForName(node))) {
        context.visited.add(node)
        return ''
      }
    }
    const labelledBy = ariaLabelledByElements(node)
    if (!context.embeddedInLabelledBy) {
      const fromLabelledBy = (labelledBy || []).map((target) => computeAccessibleName(target, {
        ...context,
        embeddedInLabelledBy: { element: target, hidden: isHiddenForName(target) },
        embeddedInDescribedBy: undefined,
        embeddedInTargetElement: undefined,
        embeddedInLabel: undefined,
        embeddedInNativeTextAlternative: undefined,
      })).join(' ')
      if (fromLabelledBy) return fromLabelledBy
    }
    const role = ariaRole(node) || ''
    const tag = tagNameOf(node)
    const input = node as HTMLInputElement
    if (context.embeddedInLabel || context.embeddedInLabelledBy || context.embeddedInTargetElement === 'descendant') {
      const ownLabels = (node as HTMLInputElement).labels
      const isOwnLabel = ownLabels ? Array.from(ownLabels as ArrayLike<Element>).includes(node) : false
      const isOwnLabelledBy = (labelledBy || []).includes(node)
      if (!isOwnLabel && !isOwnLabelledBy) {
        if (role === 'textbox') {
          context.visited.add(node)
          return tag === 'INPUT' || tag === 'TEXTAREA' ? input.value : node.textContent || ''
        }
        if (['combobox', 'listbox'].includes(role)) {
          context.visited.add(node)
          let selected: Element[]
          if (tag === 'SELECT') {
            selected = Array.from((node as HTMLSelectElement).selectedOptions)
            if (!selected.length && (node as HTMLSelectElement).options.length) selected.push((node as HTMLSelectElement).options[0])
          } else {
            const listbox = role === 'combobox'
              ? ownedElementsDeep(node).find((candidate) => ariaRole(candidate) === 'listbox') || null
              : node
            selected = listbox
              ? ownedElementsDeep(listbox).filter((candidate) => (
                ariaRole(candidate) === 'option' && candidate.getAttribute('aria-selected') === 'true'
              ))
              : []
          }
          return !selected.length && tag === 'INPUT' ? input.value : selected.map((option) => computeAccessibleName(option, descendantContext)).join(' ')
        }
        if (['progressbar', 'scrollbar', 'slider', 'spinbutton', 'meter'].includes(role)) {
          context.visited.add(node)
          return node.hasAttribute('aria-valuetext') ? node.getAttribute('aria-valuetext') || ''
            : node.hasAttribute('aria-valuenow') ? node.getAttribute('aria-valuenow') || ''
              : node.getAttribute('value') || ''
        }
        if (role === 'menu') {
          context.visited.add(node)
          return ''
        }
      }
    }
    const ariaLabel = node.getAttribute('aria-label') || ''
    if (trimFlat(ariaLabel)) {
      context.visited.add(node)
      return ariaLabel
    }
    if (!['presentation', 'none'].includes(role)) {
      if (tag === 'INPUT' && ['button', 'submit', 'reset'].includes(input.type)) {
        context.visited.add(node)
        const value = input.value || ''
        return trimFlat(value) ? value : input.type === 'submit' ? 'Submit' : input.type === 'reset' ? 'Reset' : node.getAttribute('title') || ''
      }
      if (tag === 'INPUT' && input.type === 'file') {
        context.visited.add(node)
        const labels = input.labels || []
        return labels.length && !context.embeddedInLabelledBy ? labelsToName(labels, context) : 'Choose File'
      }
      if (tag === 'INPUT' && input.type === 'image') {
        context.visited.add(node)
        const labels = input.labels || []
        if (labels.length && !context.embeddedInLabelledBy) return labelsToName(labels, context)
        const alt = node.getAttribute('alt') || ''
        if (trimFlat(alt)) return alt
        const title = node.getAttribute('title') || ''
        return trimFlat(title) ? title : 'Submit'
      }
      if (!labelledBy && tag === 'BUTTON') {
        context.visited.add(node)
        const labels = (node as HTMLButtonElement).labels || []
        if (labels.length) return labelsToName(labels, context)
      }
      if (!labelledBy && tag === 'OUTPUT') {
        context.visited.add(node)
        const labels = (node as HTMLOutputElement).labels || []
        return labels.length ? labelsToName(labels, context) : node.getAttribute('title') || ''
      }
      if (!labelledBy && (tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'INPUT')) {
        context.visited.add(node)
        const labels = input.labels || []
        if (labels.length) return labelsToName(labels, context)
        const usesPlaceholder = (tag === 'INPUT' && ['text', 'password', 'search', 'tel', 'email', 'url'].includes(input.type)) || tag === 'TEXTAREA'
        const placeholder = node.getAttribute('placeholder') || ''
        const title = node.getAttribute('title') || ''
        return !usesPlaceholder || title ? title : placeholder
      }
      if (!labelledBy && tag === 'FIELDSET') {
        context.visited.add(node)
        for (let child = node.firstElementChild; child; child = child.nextElementSibling) {
          if (tagNameOf(child) === 'LEGEND') {
            return computeAccessibleName(child, { ...descendantContext, embeddedInNativeTextAlternative: { element: child, hidden: isHiddenForName(child) } })
          }
        }
        return node.getAttribute('title') || ''
      }
      if (!labelledBy && tag === 'FIGURE') {
        context.visited.add(node)
        for (let child = node.firstElementChild; child; child = child.nextElementSibling) {
          if (tagNameOf(child) === 'FIGCAPTION') {
            return computeAccessibleName(child, { ...descendantContext, embeddedInNativeTextAlternative: { element: child, hidden: isHiddenForName(child) } })
          }
        }
        return node.getAttribute('title') || ''
      }
      if (tag === 'IMG') {
        context.visited.add(node)
        const alt = node.getAttribute('alt') || ''
        return trimFlat(alt) ? alt : node.getAttribute('title') || ''
      }
      if (tag === 'TABLE') {
        context.visited.add(node)
        for (let child = node.firstElementChild; child; child = child.nextElementSibling) {
          if (tagNameOf(child) === 'CAPTION') {
            return computeAccessibleName(child, { ...descendantContext, embeddedInNativeTextAlternative: { element: child, hidden: isHiddenForName(child) } })
          }
        }
        const summary = node.getAttribute('summary') || ''
        if (summary) return summary
      }
      if (tag === 'AREA') {
        context.visited.add(node)
        const alt = node.getAttribute('alt') || ''
        return trimFlat(alt) ? alt : node.getAttribute('title') || ''
      }
      if (tag === 'SVG' || (node as SVGElement).ownerSVGElement) {
        context.visited.add(node)
        for (let child = node.firstElementChild; child; child = child.nextElementSibling) {
          if (tagNameOf(child) === 'TITLE' && (child as SVGElement).ownerSVGElement) {
            return computeAccessibleName(child, { ...descendantContext, embeddedInLabelledBy: { element: child, hidden: isHiddenForName(child) } })
          }
        }
      }
      if ((node as SVGElement).ownerSVGElement && tag === 'A') {
        const xlinkTitle = node.getAttribute('xlink:title') || ''
        if (trimFlat(xlinkTitle)) {
          context.visited.add(node)
          return xlinkTitle
        }
      }
    }
    const summaryNameFromContent = tag === 'SUMMARY' && !['presentation', 'none'].includes(role)
    if (allowsNameFromContent(role, context.embeddedInTargetElement === 'descendant') || summaryNameFromContent ||
      context.embeddedInLabelledBy || context.embeddedInDescribedBy || context.embeddedInLabel || context.embeddedInNativeTextAlternative) {
      context.visited.add(node)
      const fromContent = nameFromContents(node, descendantContext)
      if (context.embeddedInTargetElement === 'self' ? trimFlat(fromContent) : fromContent) return fromContent
    }
    if (!['presentation', 'none'].includes(role) || tag === 'IFRAME') {
      context.visited.add(node)
      const title = node.getAttribute('title') || ''
      if (trimFlat(title)) return title
    }
    context.visited.add(node)
    return ''
  }
  const accessibleNameFor = (node: Element, options: { includeHidden?: boolean } = {}) => normalizeName(computeAccessibleName(node, {
    // Playwright's includeHidden also computes the name through hidden nodes;
    // without it an aria-hidden control has no name and can never be reported.
    includeHidden: options.includeHidden === true,
    visited: new Set<Element>(),
    embeddedInTargetElement: 'self',
  }))
  // Accessible description (W3C accdescription, ported from the injected engine's
  // `ae`): aria-describedby targets' names → aria-description → title.
  const accessibleDescriptionFor = (node: Element): string => {
    const describedBy = idRefElements(node, node.getAttribute('aria-describedby'))
    if (describedBy.length) {
      return normalizeName(describedBy.map((target) => computeAccessibleName(target, {
        includeHidden: false,
        visited: new Set<Element>(),
        embeddedInDescribedBy: { element: target, hidden: isHiddenForName(target) },
      })).join(' '))
    }
    if (node.hasAttribute('aria-description')) return normalizeName(node.getAttribute('aria-description') || '')
    return normalizeName(node.getAttribute('title') || '')
  }
  // --- Playwright-parity element state (ported from the injected engine: enabled
  // Ee/Yn/Xn, readonly Jn, checked, and the elementState facade). Powers accurate
  // not-enabled / not-editable / not-checked actionability errors. ---
  const ARIA_DISABLED_ROLES = new Set([
    'application', 'button', 'composite', 'gridcell', 'group', 'input', 'link', 'menuitem',
    'scrollbar', 'separator', 'tab', 'checkbox', 'columnheader', 'combobox', 'grid', 'listbox',
    'menu', 'menubar', 'menuitemcheckbox', 'menuitemradio', 'option', 'radio', 'radiogroup',
    'row', 'rowheader', 'searchbox', 'select', 'slider', 'spinbutton', 'switch', 'tablist',
    'textbox', 'toolbar', 'tree', 'treegrid', 'treeitem',
  ])
  const ARIA_READONLY_ROLES = new Set([
    'checkbox', 'combobox', 'grid', 'gridcell', 'listbox', 'radiogroup', 'slider',
    'spinbutton', 'textbox', 'columnheader', 'rowheader', 'searchbox', 'switch',
  ])
  const CHECKABLE_ROLES = new Set([
    'checkbox', 'radio', 'switch', 'menuitemcheckbox', 'menuitemradio', 'option', 'treeitem',
  ])
  const nativeDisabled = (node: Element) => {
    if (!['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'OPTION', 'OPTGROUP'].includes(tagNameOf(node))) return false
    if (node.hasAttribute('disabled')) return true
    if (tagNameOf(node) === 'OPTION' && node.closest('optgroup[disabled]')) return true
    const fieldset = node.closest('fieldset[disabled]')
    if (fieldset) {
      const legend = fieldset.querySelector(':scope > legend')
      if (!legend || !legend.contains(node)) return true
    }
    return false
  }
  const ariaDisabled = (node: Element | null, force = false): boolean => {
    if (!node) return false
    if (force || ARIA_DISABLED_ROLES.has(roleFor(node))) {
      const value = (node.getAttribute('aria-disabled') || '').toLowerCase()
      if (value === 'true') return true
      if (value === 'false') return false
      return ariaDisabled(node.parentElement, true)
    }
    return false
  }
  const isDisabled = (node: Element) => nativeDisabled(node) || ariaDisabled(node)
  const isReadonly = (node: Element): boolean | 'error' => {
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tagNameOf(node))) return node.hasAttribute('readonly')
    if (ARIA_READONLY_ROLES.has(roleFor(node))) return node.getAttribute('aria-readonly') === 'true'
    if ((node as HTMLElement).isContentEditable) return false
    // Fall back to the attribute: isContentEditable is unreliable outside a real
    // browser, and contenteditable="" / "true" / "plaintext-only" are editable.
    const contentEditable = node.getAttribute('contenteditable')
    if (contentEditable !== null && contentEditable.toLowerCase() !== 'false') return false
    return 'error'
  }
  const checkedState = (node: Element): boolean | 'mixed' | 'error' => {
    if (tagNameOf(node) === 'INPUT') {
      const type = (node as HTMLInputElement).type
      if (type === 'checkbox' || type === 'radio') return (node as HTMLInputElement).checked
    }
    if (CHECKABLE_ROLES.has(roleFor(node))) {
      const aria = node.getAttribute('aria-checked')
      if (aria === 'true') return true
      if (aria === 'mixed') return 'mixed'
      return false
    }
    return 'error'
  }
  // Checked state read from wherever a widget keeps it. Order: the node (or
  // its labelled control) when it is checkable; a native checkbox/radio input
  // inside it or associated through its label; a checkable ancestor within a
  // few levels (aria-checked / aria-pressed on the real control); then common
  // data attributes. 'unknown' when none of these exist.
  type CheckableRead = { state: 'checked' | 'unchecked' | 'mixed' | 'unknown'; via: string; source: Element }
  const readCheckableState = (node: Element): CheckableRead => {
    const fromCheckedState = (candidate: Element, via: string): CheckableRead | null => {
      const value = checkedState(candidate)
      if (value === 'error') return null
      return { state: value === true ? 'checked' : value === false ? 'unchecked' : 'mixed', via, source: candidate }
    }
    const control = retargetForState(node, true)
    const direct = fromCheckedState(control, control === node ? 'element' : 'label-control')
    if (direct) return direct
    const inner = node.querySelector('input[type="checkbox"], input[type="radio"]')
    if (inner) {
      const read = fromCheckedState(inner, 'inner-input')
      if (read) return read
    }
    const labelled = node.closest('label')
    const labelControl = labelled ? (labelled as HTMLLabelElement).control : null
    if (labelControl && labelControl !== node) {
      const read = fromCheckedState(labelControl, 'label-control')
      if (read) return read
    }
    const labelledBy = node.getAttribute('aria-labelledby')
    if (labelledBy) {
      for (const id of labelledBy.split(/\s+/).filter(Boolean)) {
        const ownerLabel = node.ownerDocument.getElementById(id)
        const owned = ownerLabel ? (ownerLabel as HTMLLabelElement).control : null
        if (owned) {
          const read = fromCheckedState(owned, 'labelledby-control')
          if (read) return read
        }
      }
    }
    let ancestor: Element | null = composedParentOf(node)
    for (let depth = 0; ancestor && depth < 4; depth += 1) {
      const read = fromCheckedState(ancestor, 'checkable-ancestor')
      if (read) return read
      const pressed = ancestor.getAttribute('aria-pressed')
      if (pressed === 'true' || pressed === 'false') return { state: pressed === 'true' ? 'checked' : 'unchecked', via: 'aria-pressed', source: ancestor }
      ancestor = composedParentOf(ancestor)
    }
    for (const candidate of [node, composedParentOf(node)].filter((el): el is Element => Boolean(el))) {
      const pressed = candidate.getAttribute('aria-pressed')
      if (pressed === 'true' || pressed === 'false') return { state: pressed === 'true' ? 'checked' : 'unchecked', via: 'aria-pressed', source: candidate }
      const dataState = candidate.getAttribute('data-state')
      if (dataState === 'checked' || dataState === 'unchecked') return { state: dataState, via: 'data-state', source: candidate }
      const dataChecked = candidate.getAttribute('data-checked')
      if (dataChecked === 'true' || dataChecked === 'false') return { state: dataChecked === 'true' ? 'checked' : 'unchecked', via: 'data-checked', source: candidate }
      if (candidate.hasAttribute('data-checked') && candidate.hasAttribute('data-unchecked')) {
        // Booking-style spans toggle which of two markers is present.
        return { state: 'unknown', via: 'marker-attributes', source: candidate }
      }
    }
    return { state: 'unknown', via: 'none', source: node }
  }
  // --- ARIA state predicates (ported from the injected engine: jt/Vt/zt/Qt). ---
  const SELECTABLE_ROLES = new Set(['gridcell', 'option', 'row', 'tab', 'rowheader', 'columnheader', 'treeitem'])
  const EXPANDABLE_ROLES = new Set(['application', 'button', 'checkbox', 'combobox', 'gridcell', 'link', 'listbox', 'menuitem', 'row', 'rowheader', 'tab', 'treeitem', 'columnheader', 'menuitemcheckbox', 'menuitemradio', 'switch'])
  const LEVEL_ROLES = new Set(['heading', 'listitem', 'row', 'treeitem'])
  const selectedState = (node: Element): boolean => {
    if (tagNameOf(node) === 'OPTION') return (node as HTMLOptionElement).selected
    if (SELECTABLE_ROLES.has(roleFor(node))) return node.getAttribute('aria-selected') === 'true'
    return false
  }
  const pressedState = (node: Element): boolean | 'mixed' => {
    if (roleFor(node) === 'button') {
      const aria = node.getAttribute('aria-pressed')
      if (aria === 'true') return true
      if (aria === 'mixed') return 'mixed'
    }
    return false
  }
  const expandedState = (node: Element): boolean | undefined => {
    if (tagNameOf(node) === 'DETAILS') return (node as HTMLDetailsElement).open
    if (EXPANDABLE_ROLES.has(roleFor(node))) {
      const aria = node.getAttribute('aria-expanded')
      return aria === null ? undefined : aria === 'true'
    }
    return undefined
  }
  const levelFor = (node: Element): number => {
    const tagLevel = ({ H1: 1, H2: 2, H3: 3, H4: 4, H5: 5, H6: 6 } as Record<string, number>)[tagNameOf(node)]
    if (tagLevel) return tagLevel
    if (LEVEL_ROLES.has(roleFor(node))) {
      const raw = node.getAttribute('aria-level')
      const parsed = raw === null ? Number.NaN : Number(raw)
      if (Number.isInteger(parsed) && parsed >= 1) return parsed
    }
    return 0
  }
  const retargetForState = (node: Element, followLabel: boolean): Element => {
    if (followLabel && tagNameOf(node) === 'LABEL') {
      const control = (node as HTMLLabelElement).control
      if (control) return control
    }
    return node
  }
  type ElementStateName = 'visible' | 'hidden' | 'enabled' | 'disabled' | 'editable' | 'connected' | 'checked' | 'unchecked' | 'selected' | 'pressed' | 'expanded'
  const elementState = (node: Element, state: ElementStateName): { matches: boolean; received: string } => {
    const target = retargetForState(node, !(state === 'visible' || state === 'hidden'))
    if (!target.isConnected) {
      return state === 'hidden' ? { matches: true, received: 'hidden' } : { matches: false, received: 'error:notconnected' }
    }
    if (state === 'connected') return { matches: true, received: 'connected' }
    if (state === 'visible' || state === 'hidden') {
      const visible = isVisible(target)
      return { matches: state === 'visible' ? visible : !visible, received: visible ? 'visible' : 'hidden' }
    }
    if (state === 'enabled' || state === 'disabled') {
      const disabled = isDisabled(target)
      return { matches: state === 'disabled' ? disabled : !disabled, received: disabled ? 'disabled' : 'enabled' }
    }
    if (state === 'editable') {
      const disabled = isDisabled(target)
      const readonly = isReadonly(target)
      // 'error' means the node has no editable surface at all (not an input /
      // textarea / select / [contenteditable] / aria-readonly role).
      const blocked = readonly === 'error' ? true : readonly
      return { matches: !disabled && !blocked, received: disabled ? 'disabled' : blocked ? 'readOnly' : 'editable' }
    }
    if (state === 'selected') {
      const selected = selectedState(target)
      return { matches: selected, received: selected ? 'selected' : 'unselected' }
    }
    if (state === 'pressed') {
      const pressed = pressedState(target)
      return { matches: pressed === true, received: pressed === 'mixed' ? 'mixed' : pressed ? 'pressed' : 'unpressed' }
    }
    if (state === 'expanded') {
      const expanded = expandedState(target)
      return { matches: expanded === true, received: expanded === true ? 'expanded' : 'collapsed' }
    }
    const checked = checkedState(target)
    const isChecked = checked === true
    return { matches: (state === 'checked') === isChecked, received: isChecked ? 'checked' : 'unchecked' }
  }
  // Applies the getByRole state filters with Playwright's strict semantics: the
  // raw state must equal the requested value, so an element without the relevant
  // aria attribute (state undefined, or 'mixed'/'error') matches neither true nor
  // false.
  const roleStateMatches = (node: Element, descriptor: LocatorDescriptor): boolean => {
    if (descriptor.checked !== undefined && checkedState(node) !== descriptor.checked) return false
    if (descriptor.pressed !== undefined && pressedState(node) !== descriptor.pressed) return false
    if (descriptor.expanded !== undefined && expandedState(node) !== descriptor.expanded) return false
    if (descriptor.selected !== undefined && selectedState(node) !== descriptor.selected) return false
    if (descriptor.disabled !== undefined && isDisabled(node) !== descriptor.disabled) return false
    if (descriptor.level !== undefined && levelFor(node) !== descriptor.level) return false
    return true
  }
  const queryAllDeep = (scope: ParentNode, selector: string): Element[] => {
    const nodes: Element[] = []
    const visit = (root: ParentNode) => {
      const matches = Array.from(root.querySelectorAll(selector))
      nodes.push(...matches)
      for (const node of Array.from(root.querySelectorAll('*'))) {
        const shadowRoot = (node as Element & { shadowRoot?: ShadowRoot | null }).shadowRoot
        if (shadowRoot) visit(shadowRoot)
      }
    }
    visit(scope)
    return nodes
  }
  const allElementsDeep = (scope: ParentNode): Element[] => {
    const nodes: Element[] = []
    const visit = (root: ParentNode) => {
      for (const node of Array.from(root.querySelectorAll('*'))) {
        nodes.push(node)
        const shadowRoot = (node as Element & { shadowRoot?: ShadowRoot | null }).shadowRoot
        if (shadowRoot) visit(shadowRoot)
      }
    }
    visit(scope)
    return nodes
  }
  const resolveFrameScopes = (scope: ParentNode, frameSelectors: string[]): ParentNode[] => {
    let scopes: ParentNode[] = [scope]
    for (const frameSelector of frameSelectors) {
      const nextScopes: ParentNode[] = []
      for (const frameScope of scopes) {
        const frames = queryAllDeep(frameScope, frameSelector).filter((node) => (
          node instanceof HTMLIFrameElement || node instanceof HTMLFrameElement
        ))
        for (const frame of frames) {
          let frameDocument: Document | null = null
          try {
            const frameWindow = (frame as HTMLIFrameElement | HTMLFrameElement).contentWindow
            frameDocument = (frame as HTMLIFrameElement | HTMLFrameElement).contentDocument || frameWindow?.document || null
          } catch {
            frameDocument = null
          }
          if (frameDocument) nextScopes.push(frameDocument)
        }
      }
      scopes = nextScopes
      if (scopes.length === 0) break
    }
    return scopes
  }
  const cssPathFor = (node: Element) => {
    if (node.id) return `#${escapeCss(node.id)}`
    const parts: string[] = []
    let current: Element | null = node
    while (current && isElementNode(current)) {
      const tag = current.tagName.toLowerCase()
      if (tag === 'html') {
        parts.unshift('html')
        break
      }
      const parent = current.parentElement
      if (!parent) {
        parts.unshift(tag)
        break
      }
      const siblings = Array.from(parent.children as HTMLCollectionOf<Element>).filter((sibling) => sibling.tagName === current?.tagName)
      const index = siblings.indexOf(current) + 1
      parts.unshift(siblings.length > 1 ? `${tag}:nth-of-type(${index})` : tag)
      current = parent
    }
    return parts.join(' > ')
  }
  const nodeIdFor = (node: Element) => {
    const path = cssPathFor(node)
    return path ? `css:${path}` : ''
  }
  const selectorFor = (node: Element) => {
    const tag = node.tagName.toLowerCase()
    const id = node.getAttribute('id')
    if (id) return `#${escapeCss(id)}`
    const name = node.getAttribute('name')
    if (name) return `${tag}[name="${escapeCss(name)}"]`
    const type = node.getAttribute('type')
    if (type) return `${tag}[type="${escapeCss(type)}"]`
    return tag
  }
  const boxFor = (node: Element) => {
    const rect = node.getBoundingClientRect()
    let frameOffsetX = 0
    let frameOffsetY = 0
    let currentWindow: Window | null = node.ownerDocument?.defaultView || null
    // Walk same-origin ancestor frames to accumulate their offsets. Accessing
    // `frameElement` across an origin boundary throws a SecurityError, which is
    // exactly the cross-origin (OOPIF) case: stop walking and leave the box in
    // frame-local coordinates — the CDP layer translates those to top-level.
    try {
      while (currentWindow?.frameElement) {
        const frameRect = currentWindow.frameElement.getBoundingClientRect()
        frameOffsetX += frameRect.x
        frameOffsetY += frameRect.y
        currentWindow = currentWindow.frameElement.ownerDocument?.defaultView || null
      }
    } catch {
      // Cross-origin ancestor: keep the frame-local box.
    }
    return {
      x: rect.x + frameOffsetX,
      y: rect.y + frameOffsetY,
      width: rect.width,
      height: rect.height,
    }
  }
  const visibleRect = (node: Element) => {
    if (!isVisible(node)) return null
    const box = boxFor(node)
    if (box.y + box.height < 0 || box.x + box.width < 0 || box.y > window.innerHeight || box.x > window.innerWidth) return null
    return {
      x: Math.round(box.x * 10) / 10,
      y: Math.round(box.y * 10) / 10,
      width: Math.round(box.width * 10) / 10,
      height: Math.round(box.height * 10) / 10,
    }
  }
  const scrollNodeIntoViewIfNeeded = (node: Element) => {
    const element = node as HTMLElement
    const before = element.getBoundingClientRect()
    // Measure against the element's OWN window: a node inside a same-origin
    // iframe has frame-local rects, and comparing those with the top viewport
    // said "in view" for a frame sitting 1800 px below the fold.
    const ownDocument = element.ownerDocument
    const ownWindow = ownDocument.defaultView
    const viewportWidth = Math.max(0, (ownWindow && ownWindow.innerWidth) || ownDocument.documentElement.clientWidth || 0)
    const viewportHeight = Math.max(0, (ownWindow && ownWindow.innerHeight) || ownDocument.documentElement.clientHeight || 0)
    let needsScroll = before.top < 0 ||
      before.left < 0 ||
      before.bottom > viewportHeight ||
      before.right > viewportWidth
    // Walk the same-origin frame chain: any ancestor frame element that is
    // itself out of its window's view needs the scroll too (scrollIntoView
    // propagates through same-origin frames).
    try {
      let frameWindow: Window | null = ownWindow
      while (!needsScroll && frameWindow?.frameElement) {
        const frameRect = frameWindow.frameElement.getBoundingClientRect()
        const parentWindow = frameWindow.frameElement.ownerDocument?.defaultView || null
        const parentWidth = Math.max(0, (parentWindow && parentWindow.innerWidth) || 0)
        const parentHeight = Math.max(0, (parentWindow && parentWindow.innerHeight) || 0)
        if (frameRect.bottom <= 0 || frameRect.right <= 0 || frameRect.top >= parentHeight || frameRect.left >= parentWidth) needsScroll = true
        frameWindow = parentWindow
      }
    } catch {
      // Cross-origin ancestor: the CDP layer scrolls the frame owner.
    }
    if (needsScroll && typeof element.scrollIntoView === 'function') {
      element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'auto' })
    }
    return {
      scrolled: needsScroll,
      ...boxFor(element),
    }
  }
  const resolve = (scope: ParentNode, descriptor: LocatorDescriptor): Element[] => {
    if (descriptor.frameSelectors?.length) {
      return resolveFrameScopes(scope, descriptor.frameSelectors).flatMap((frameScope) => resolve(frameScope, {
        ...descriptor,
        frameSelectors: undefined,
      }))
    }

    if (descriptor.base) {
      return resolve(scope, descriptor.base).flatMap((base) => resolve(base, { ...descriptor, base: undefined }))
    }

    let nodes: Element[] = []
    switch (descriptor.kind) {
      case 'css':
        nodes = queryAllDeep(scope, descriptor.value)
        break
      case 'ref': {
        let target = axNodeForRef(descriptor.value)
        if (!target && scope === document) {
          // The node the ref held was replaced by a re-render; find its
          // equivalent before declaring the ref stale.
          const reanchored = reanchorAxRef(descriptor.value)
          if (reanchored) {
            target = reanchored.node
            lastAxRefReanchor = reanchored.info
          }
        }
        if (target && descriptor.documentToken && documentTokenFor(target.ownerDocument) !== descriptor.documentToken) break
        if (target && descriptor.expectedText !== undefined && renderedTextFor(target) !== descriptor.expectedText) break
        nodes = target && (scope === document || scope === target || scope.contains(target)) ? [target] : []
        break
      }
      case 'text': {
        const matchesValue = descriptorValueMatcher(descriptor)
        nodes = allElementsDeep(scope)
          .filter((node) => isVisible(node))
          .filter((node) => matchesValue(renderedTextFor(node)))
          .sort((left, right) => {
            const leftTextLength = renderedTextFor(left).length
            const rightTextLength = renderedTextFor(right).length
            if (leftTextLength !== rightTextLength) return leftTextLength - rightTextLength
            const leftBox = boxFor(left)
            const rightBox = boxFor(right)
            return (leftBox.width * leftBox.height) - (rightBox.width * rightBox.height)
          })
        break
      }
      case 'role': {
        const matchesName = descriptor.namePattern
          ? patternMatcherFor(descriptor.namePattern)
          : descriptor.name ? textMatcherFor(descriptor.name, descriptor.exact) : null
        nodes = allElementsDeep(scope).filter((node) => {
          if (roleFor(node).toLowerCase() !== descriptor.value.toLowerCase()) return false
          if (descriptor.includeHidden !== true && isHiddenForAria(node)) return false
          if (!roleStateMatches(node, descriptor)) return false
          return matchesName ? matchesName(accessibleNameFor(node, { includeHidden: descriptor.includeHidden === true })) : true
        })
        break
      }
      case 'label': {
        // Playwright parity: getByLabel matches the native <label> association
        // OR the ARIA-provided name (aria-label / aria-labelledby). It never
        // matches a placeholder — that is getByPlaceholder. Production traces
        // (IGN, Tumblr) showed models calling getByLabel on aria-label-only
        // inputs because tab.inspect() reported the field as `ariaLabel`.
        const matchesValue = descriptorValueMatcher(descriptor)
        nodes = queryAllDeep(scope, LABELLABLE_SELECTOR).filter((node) => labelMatchTextsFor(node).some((text) => matchesValue(text)))
        break
      }
      case 'placeholder': {
        const matchesValue = descriptorValueMatcher(descriptor)
        nodes = queryAllDeep(scope, 'input, textarea').filter((node) => matchesValue((node as HTMLInputElement).placeholder || ''))
        break
      }
      case 'testid':
        nodes = queryAllDeep(scope, `[data-testid="${escapeCss(descriptor.value)}"], [data-test-id="${escapeCss(descriptor.value)}"], [data-test="${escapeCss(descriptor.value)}"]`)
        break
      case 'alttext': {
        const matchesValue = descriptorValueMatcher(descriptor)
        nodes = queryAllDeep(scope, 'img[alt], area[alt], input[type="image"][alt], [role="img"][alt]')
          .filter((node) => matchesValue(node.getAttribute('alt') || ''))
        break
      }
      case 'title': {
        const matchesValue = descriptorValueMatcher(descriptor)
        nodes = queryAllDeep(scope, '[title]').filter((node) => matchesValue(node.getAttribute('title') || ''))
        break
      }
      default:
        nodes = []
    }

    if (descriptor.hasText) {
      const matchesHasText = textMatcherFor(descriptor.hasText || '', descriptor.exact)
      nodes = nodes.filter((node) => matchesHasText(node.textContent || ''))
    }
    if (descriptor.visible === true) {
      nodes = nodes.filter((node) => isVisible(node))
    } else if (descriptor.visible === false) {
      nodes = nodes.filter((node) => !isVisible(node))
    }
    if (descriptor.has) {
      const sub = descriptor.has
      nodes = nodes.filter((node) => resolve(node, sub).length > 0)
    }

    if (typeof descriptor.index === 'number') {
      const index = descriptor.index < 0 ? nodes.length + descriptor.index : descriptor.index
      return nodes[index] ? [nodes[index]] : []
    }
    return nodes
  }
  // Visible interactive surface used by both the observation snapshot and the
  // no-match candidate suggester.
  const INTERACTIVE_SELECTOR = [
    'a[href]', 'button', 'input', 'textarea', 'select', 'summary', '[contenteditable="true"]',
    '[role="button"]', '[role="link"]', '[role="checkbox"]', '[role="radio"]', '[role="switch"]',
    '[role="tab"]', '[role="textbox"]', '[role="searchbox"]', '[role="combobox"]', '[role="listbox"]',
    '[role="option"]', '[role="menu"]', '[role="menuitem"]', '[role="menuitemcheckbox"]',
    '[role="menuitemradio"]', '[role="slider"]', '[aria-haspopup]', '[aria-controls]',
  ].join(',')
  // When a locator matches nothing, suggest the closest visible interactive
  // elements so the caller can retarget instead of re-guessing. Scores by role
  // match (for getByRole) and accessible-name/text similarity to what the
  // locator was looking for. CSS/testid selectors are precise — a fuzzy
  // suggestion there would be noise — so they get no candidates.
  // The text a locator "wanted", for similarity scoring. A regex name
  // (`{ name: /^MLS$/ }`) contributes its literal characters with anchors and
  // escapes stripped — before this, pattern locators scored on role alone and
  // the hint listed the first five same-role elements in DOM order (Fox Sports).
  const wantedTextOf = (descriptor: LocatorDescriptor): string => {
    const raw = descriptor.kind === 'role'
      ? (descriptor.name || descriptor.namePattern || '')
      : (descriptor.value || descriptor.valuePattern || '')
    const isPattern = descriptor.kind === 'role' ? !descriptor.name && Boolean(descriptor.namePattern) : !descriptor.value && Boolean(descriptor.valuePattern)
    if (!isPattern) return clean(raw)
    return clean(String(raw)
      .replace(/\\([^dDwWsSbB])/g, '$1')
      .replace(/\\[dDwWsSbB]/g, ' ')
      .replace(/\(\?[:=!<]?/g, '')
      .replace(/[\^$()[\]{}*+?|.]/g, ' '))
  }
  type Candidate = { role: string; name: string; cssPath: string; elementHtml: string; ref?: string }
  type CandidateSearch = { candidates: Candidate[]; visibleRoleCount: number; wantedRole: string; wantedText: string }
  const searchCandidates = (descriptor: LocatorDescriptor): CandidateSearch => {
    const empty = { candidates: [] as Candidate[], visibleRoleCount: 0, wantedRole: '', wantedText: '' }
    if (descriptor.kind === 'css' || descriptor.kind === 'testid' || descriptor.kind === 'ref') return empty
    const wantedRole = descriptor.kind === 'role' ? clean(descriptor.value).toLowerCase() : ''
    const wantedText = wantedTextOf(descriptor)
    if (!wantedRole && !wantedText) return empty
    const wantedTokens = wantedText.toLowerCase().split(/\s+/).filter(Boolean)
    const similarity = (actual: string): number => {
      const a = clean(actual).toLowerCase()
      const w = wantedText.toLowerCase()
      if (!w || !a) return 0
      if (a === w) return 1
      if (a.includes(w) || w.includes(a)) return 0.8
      if (!wantedTokens.length) return 0
      const actualTokens = new Set(a.split(/\s+/).filter(Boolean))
      let shared = 0
      for (const token of wantedTokens) if (actualTokens.has(token)) shared += 1
      return (shared / wantedTokens.length) * 0.6
    }
    // Accessibility skip-links ("Skip to main content") are visible and often
    // the closest link by similarity, but they are never the intended target —
    // suggesting them is noise (observed in the held-out eval).
    const SKIP_LINK = /^\s*skip\s+(to|navigation|past|main|content)\b/i
    let visibleRoleCount = 0
    // Same visibility contract as the resolver: a geometry-visible node under
    // an aria-hidden ancestor is one getByRole will refuse, so never offer it.
    const scored = collectVisible(INTERACTIVE_SELECTOR, 200, (node) => node)
      .filter((node) => !isHiddenForAria(node))
      .map((node) => {
        const role = roleFor(node)
        const name = accessibleNameFor(node) || renderedTextFor(node)
        const roleMatches = Boolean(wantedRole) && role.toLowerCase() === wantedRole
        if (roleMatches) visibleRoleCount += 1
        const nameScore = wantedText ? similarity(name) : 0
        // A role match alone is not a suggestion: with a name given, the
        // candidate must resemble it; with no name, any same-role element will do.
        const qualifies = wantedText ? nameScore > 0 : roleMatches
        const score = (roleMatches ? 1 : 0) + nameScore * 2
        return { node, role, name: clean(name, 120), score, qualifies }
      })
      .filter((candidate) => candidate.qualifies && candidate.score >= 0.4 && !SKIP_LINK.test(candidate.name))
      .sort((left, right) => right.score - left.score)
      .slice(0, 5)
    return {
      wantedRole,
      wantedText,
      visibleRoleCount,
      candidates: scored.map((candidate) => ({
        role: candidate.role,
        name: candidate.name,
        cssPath: cssPathFor(candidate.node),
        elementHtml: elementStartTagFor(candidate.node),
        // Hand the model the handle it already acts on, when the node is in the
        // current tree; the CSS path stays as the fallback.
        ...(axHasRef(candidate.node) ? { ref: axRefFor(candidate.node) } : {}),
      })),
    }
  }
  const suggestCandidates = (descriptor: LocatorDescriptor): Candidate[] => searchCandidates(descriptor).candidates
  // Matches that exist in the DOM but are excluded from the accessibility tree
  // (aria-hidden ancestor, display:none). The resolver skips them by design; the
  // error must say so instead of "not found" (Dillards minicart "Checkout").
  const hiddenMatchesFor = (descriptor: LocatorDescriptor): { count: number; under: string; cssPath: string } | null => {
    if (descriptor.kind !== 'role' || descriptor.includeHidden === true) return null
    let hidden: Element[] = []
    try {
      hidden = resolve(document, { ...descriptor, includeHidden: true, index: undefined }).filter((node) => isHiddenForAria(node))
    } catch {
      return null
    }
    if (!hidden.length) return null
    const first = hidden[0]
    const hiddenAncestor = first.closest('[aria-hidden="true"]')
    return {
      count: hidden.length,
      under: hiddenAncestor ? elementStartTagFor(hiddenAncestor) : 'a display:none / visibility:hidden ancestor',
      cssPath: cssPathFor(first),
    }
  }
  // "element not found" with everything the model needs to retarget in one
  // step: hidden matches, index-range misses, candidates (ref-first), and an
  // explicit "nothing resembles it" when no candidate qualifies.
  const describeNoMatch = (descriptor: LocatorDescriptor) => {
    const search = searchCandidates(descriptor)
    const hidden = hiddenMatchesFor(descriptor)
    let indexRange: { index: number; count: number } | null = null
    if (typeof descriptor.index === 'number') {
      try {
        indexRange = { index: descriptor.index, count: resolve(document, { ...descriptor, index: undefined }).length }
      } catch {
        indexRange = null
      }
    }
    return {
      ok: false as const,
      error: 'element not found',
      matchCount: 0,
      candidates: search.candidates,
      noMatch: {
        wantedRole: search.wantedRole,
        wantedText: search.wantedText,
        visibleRoleCount: search.visibleRoleCount,
        ...(hidden ? { hidden } : {}),
        ...(indexRange ? { indexRange } : {}),
      },
    }
  }
  type ActionTargetResolution =
    | { ok: true; node: Element; matchCount: number; visibleMatchCount: number; reanchored?: AxRefReanchor }
    | { ok: false; error: string; matchCount: number; visibleMatchCount?: number; candidates?: ReturnType<typeof suggestCandidates>; noMatch?: ReturnType<typeof describeNoMatch>['noMatch']; node?: undefined }
  const resolveActionTarget = (descriptor: LocatorDescriptor): ActionTargetResolution => {
    lastAxRefReanchor = null
    const nodes = resolve(document, descriptor)
    const reanchored = lastAxRefReanchor
    lastAxRefReanchor = null
    if (nodes.length === 0) {
      // A ref that resolves to nothing is almost always stale: the page (or
      // the element) changed since the tree that minted it. Say so, and say
      // what to do, instead of the generic "element not found".
      if (descriptor.kind === 'ref') {
        return {
          ok: false,
          error: 'element not found: ref ' + normalizeAxRef(descriptor.value) + ' is not in the current accessibility tree (the page changed since the tab.ax.get() that produced it). Call tab.ax.get() again and use a fresh ref.',
          matchCount: 0,
          candidates: [],
        }
      }
      return describeNoMatch(descriptor)
    }
    if (nodes.length === 1) {
      return { ok: true, node: nodes[0], matchCount: 1, visibleMatchCount: isVisible(nodes[0]) ? 1 : 0, ...(reanchored ? { reanchored } : {}) }
    }

    const visibleNodes = nodes.filter((node) => isVisible(node))
    if (visibleNodes.length === 1) {
      return {
        ok: true,
        node: visibleNodes[0],
        matchCount: nodes.length,
        visibleMatchCount: 1,
      }
    }
    if (visibleNodes.length > 1) {
      return {
        ok: false,
        error: `strict mode violation: locator matched ${nodes.length} elements (${visibleNodes.length} visible); use first(), nth(), or a more specific locator.`,
        matchCount: nodes.length,
        visibleMatchCount: visibleNodes.length,
      }
    }
    return {
      ok: true,
      node: nodes[0],
      matchCount: nodes.length,
      visibleMatchCount: 0,
    }
  }
  const pointForBox = (box: { x: number; y: number; width: number; height: number }) => ({
    x: box.x + box.width / 2,
    y: box.y + box.height / 2,
  })
  const sameBox = (
    left: { x: number; y: number; width: number; height: number },
    right: { x: number; y: number; width: number; height: number },
  ) => left.x === right.x && left.y === right.y && left.width === right.width && left.height === right.height
  const waitForAnimationFrame = () => new Promise<void>((resolvePromise) => {
    if (typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => resolvePromise())
      return
    }
    window.setTimeout(resolvePromise, 0)
  })
  const waitForStableBox = async (node: Element) => {
    let previous = boxFor(node)
    let stableCount = 0
    for (let index = 0; index < 10; index += 1) {
      await waitForAnimationFrame()
      const next = boxFor(node)
      if (sameBox(previous, next)) {
        stableCount += 1
        previous = next
        if (stableCount >= 2) break
        continue
      }
      stableCount = 0
      previous = next
    }
    return previous
  }
  const elementStartTagFor = (node: Element) => {
    const outer = node.outerHTML || ''
    const index = outer.indexOf('>')
    return index >= 0 ? outer.slice(0, index + 1) : outer.slice(0, 500)
  }
  // selectOption accepts Playwright's shapes: 'value-or-label', { value },
  // { label }, { index }, or an array of those for <select multiple>.
  type SelectOptionChoice = { value?: string; label?: string; index?: number; raw?: string }
  const normalizeSelectOptionChoices = (raw: unknown): SelectOptionChoice[] => {
    const items = Array.isArray(raw) ? raw : [raw]
    const choices: SelectOptionChoice[] = []
    for (const item of items) {
      if (item === undefined || item === null) continue
      if (typeof item === 'string' || typeof item === 'number') {
        choices.push({ raw: String(item) })
        continue
      }
      if (typeof item === 'object') {
        const record = item as Record<string, unknown>
        const choice: SelectOptionChoice = {}
        if (typeof record.value === 'string' || typeof record.value === 'number') choice.value = String(record.value)
        if (typeof record.label === 'string') choice.label = record.label
        if (typeof record.index === 'number' && Number.isInteger(record.index)) choice.index = record.index
        if (choice.value !== undefined || choice.label !== undefined || choice.index !== undefined) choices.push(choice)
      }
    }
    return choices
  }
  const describeSelectOptionChoice = (choice: SelectOptionChoice) => {
    if (choice.raw !== undefined) return JSON.stringify(choice.raw)
    const parts: string[] = []
    if (choice.value !== undefined) parts.push(`value ${JSON.stringify(choice.value)}`)
    if (choice.label !== undefined) parts.push(`label ${JSON.stringify(choice.label)}`)
    if (choice.index !== undefined) parts.push(`index ${choice.index}`)
    return parts.join(', ')
  }
  const matchSelectOption = (options: HTMLOptionElement[], choice: SelectOptionChoice): HTMLOptionElement | null => {
    const labelOf = (option: HTMLOptionElement) => (option.label || option.textContent || '').trim()
    const byLabel = (label: string) => {
      const wanted = label.trim()
      return options.find((option) => labelOf(option) === wanted)
        || options.find((option) => labelOf(option).toLowerCase() === wanted.toLowerCase())
        || null
    }
    if (choice.index !== undefined) return options[choice.index] || null
    if (choice.value !== undefined) {
      const byValue = options.find((option) => option.value === choice.value) || null
      if (byValue || choice.label === undefined) return byValue
    }
    if (choice.label !== undefined) return byLabel(choice.label)
    if (choice.raw !== undefined) {
      return options.find((option) => option.value === choice.raw) || byLabel(choice.raw)
    }
    return null
  }
  // Labels/classes that mark a control as "close this overlay" so an obstructed
  // click can point the caller straight at the dismiss affordance.
  const OVERLAY_DISMISS_LABEL =/(^|\b)(close|dismiss|no thanks|not now|maybe later|skip|reject|decline|got it|accept|agree|allow all)(\b|$)/i
  const CLOSE_GLYPH = /^[×✕✖xX]$/
  const CLICKABLE_SELECTOR = 'a[href], button, [role="button"], [role="link"], label, input, select, textarea, [role="checkbox"], [role="radio"], [role="tab"], [role="menuitem"], [role="option"], [onclick], [tabindex]'
  // Walk up to the nearest positioned / dialog ancestor so the dismiss search is
  // scoped to the covering surface, not the whole document.
  const overlayContainerFor = (element: Element): Element => {
    let current: Element | null = element
    for (let depth = 0; depth < 8 && current; depth += 1) {
      const style = computedStyleOf(current)
      const position = style ? style.position : ''
      const role = (current.getAttribute('role') || '').toLowerCase()
      if (role === 'dialog' || role === 'alertdialog' || position === 'fixed' || position === 'absolute' || position === 'sticky') return current
      current = current.parentElement
    }
    return element
  }
  // A real dismissable overlay (modal/banner/popup) vs an element that merely
  // covers the target as part of the page content (a control's visual layer, a
  // link's inner span). Only the former should be "dismissed".
  const isDismissableOverlay = (container: Element): boolean => {
    const role = (container.getAttribute('role') || '').toLowerCase()
    if (role === 'dialog' || role === 'alertdialog') return true
    const style = computedStyleOf(container)
    const position = style ? style.position : ''
    if (position !== 'fixed' && position !== 'absolute' && position !== 'sticky') return false
    const rect = container.getBoundingClientRect()
    const viewport = Math.max(1, (window.innerWidth || 0) * (window.innerHeight || 0))
    return (rect.width * rect.height) >= viewport * 0.12
  }
  // Nearest clickable element at/above the intercepting node — for the cover-
  // element case where the thing on top IS interactive (e.g. a radio's styled
  // inner span, a nav link's text span), so clicking it directly works. Also
  // treats an element that is visibly clickable without being semantic — a
  // pointer cursor, an onclick handler, or an e-learning player's visual layer
  // (Articulate Storyline draws slide objects above aria-hidden a11y proxies)
  // — as click-through-able.
  const hasPointerCursor = (node: Element): boolean => {
    const style = computedStyleOf(node)
    return Boolean(style && style.cursor === 'pointer')
  }
  const isVisualClickLayer = (node: Element): boolean => (
    node.hasAttribute('onclick') || /(^|\s)(cursor-hover|slide-object)(\s|$)/.test(typeof node.className === 'string' ? node.className : '')
  )
  const clickableElementFor = (element: Element): Element | null => {
    let current: Element | null = element
    for (let depth = 0; depth < 5 && current; depth += 1) {
      if (typeof current.matches === 'function' && current.matches(CLICKABLE_SELECTOR)) return current
      if (isVisualClickLayer(current)) return current
      if (hasPointerCursor(current)) {
        // `cursor: pointer` is inherited: climb to the outermost contiguous
        // pointer element, which is the control, not a decorative child — but
        // never past a real control (a <button> inside a pointer-styled card
        // is the target, not the card).
        let root: Element = current
        for (let up = 0; up < 5 && root.parentElement && hasPointerCursor(root.parentElement); up += 1) {
          if (typeof root.matches === 'function' && root.matches(CLICKABLE_SELECTOR)) break
          root = root.parentElement
        }
        return root
      }
      current = current.parentElement
    }
    return null
  }
  const dismissControlWithin = (root: Element): Element | null => {
    const candidates = Array.from(root.querySelectorAll(
      'button, [role="button"], a[href], [aria-label], [title], [data-dismiss], [data-testid*="close" i], [class*="close" i], [class*="dismiss" i]',
    )).slice(0, 300)
    for (const candidate of candidates) {
      if (!isVisible(candidate)) continue
      const className = typeof candidate.className === 'string' ? candidate.className : ''
      const label = [
        candidate.getAttribute('aria-label'),
        candidate.getAttribute('title'),
        candidate.getAttribute('data-testid'),
        className,
      ].filter(Boolean).join(' ')
      const text = (candidate.textContent || '').trim()
      if (OVERLAY_DISMISS_LABEL.test(label) || CLOSE_GLYPH.test(text)) return candidate
    }
    return null
  }
  // Structured description of the element intercepting a click plus the right
  // recovery so the caller acts in one step instead of blindly retrying the
  // blocked target. `recovery.kind`:
  //  - 'dismiss'     true overlay with a close control → click it, then retry
  //  - 'clickThrough' the intercepting element is itself interactive (covers
  //                   the target as a visual layer) → click it directly
  //  - 'force'       overlay/cover with no actionable handle → retry { force }
  //  - 'frame'       the intercepting element is an iframe laid over the page
  //                  → act inside it with frameLocator (or close the widget)
  const describeHitTarget = (target: Element) => {
    const overlay = overlayContainerFor(target)
    const dismiss = isDismissableOverlay(overlay) ? dismissControlWithin(overlay) : null
    let recovery: { kind: string; cssPath?: string; elementHtml?: string; frameSrc?: string }
    if (dismiss) {
      // A dismissable dialog with a close control wins even when the hit lands
      // on an iframe inside it: closing the dialog is the way out.
      recovery = { kind: 'dismiss', cssPath: cssPathFor(dismiss), elementHtml: elementStartTagFor(dismiss) }
    } else if (target.tagName === 'IFRAME') {
      // A third-party widget iframe laid over the page (DNS-connect flows,
      // chat/support widgets, checkout hosts): the controls live inside it.
      recovery = { kind: 'frame', cssPath: cssPathFor(target), elementHtml: elementStartTagFor(target), frameSrc: target.getAttribute('src') || '' }
    } else {
      const clickable = clickableElementFor(target)
      recovery = clickable
        ? { kind: 'clickThrough', cssPath: cssPathFor(clickable), elementHtml: elementStartTagFor(clickable) }
        : { kind: 'force' }
    }
    return {
      cssPath: cssPathFor(target),
      elementHtml: elementStartTagFor(target),
      role: roleFor(target),
      name: accessibleNameFor(target).slice(0, 120),
      recovery,
    }
  }
  // --- Hit acceptance (what counts as "the click reaches the target") ---
  // Goes as far as the Codex Chrome plugin's AX click: the hit may be the
  // target, anything inside it (composed tree), an ancestor (pointer-events:
  // none targets), the target's label or anything inside it (a styled radio
  // span next to a visually-hidden input), a label's control, or any element
  // that shares the target's nearest interactive owner (an SVG path or heading
  // inside the same button/link/card). Anything else is a real cover.
  const HIT_OWNER_SELECTOR = `${INTERACTIVE_SELECTOR}, label, [onclick], [tabindex]`
  const closestHitOwner = (node: Element): Element | null => {
    let current: Element | null = node
    for (let depth = 0; current && depth < 64; depth += 1) {
      if (typeof current.matches === 'function' && current.matches(HIT_OWNER_SELECTOR)) return current
      current = composedParentOf(current)
    }
    return null
  }
  const hitAccepted = (target: Element, hit: Element): boolean => {
    if (hit === target || composedContains(target, hit) || composedContains(hit, target)) return true
    for (const label of labelsOf(target)) {
      if (label === hit || composedContains(label, hit)) return true
    }
    if (tagNameOf(target) === 'LABEL') {
      const control = (target as HTMLLabelElement).control
      if (control && (control === hit || composedContains(control, hit))) return true
    }
    const targetOwner = closestHitOwner(target)
    const hitOwner = closestHitOwner(hit)
    return Boolean(targetOwner && hitOwner && targetOwner === hitOwner)
  }
  // --- Occlusion ---
  // `isVisible` and `isInViewport` answer from style and geometry alone, so a
  // result list under a full-page app interstitial passed both, and the agent
  // reported the list as displayed (Rotten Tomatoes, Nov 2026 fleet runs).
  // For the accessibility tree's marker: a dialog-like surface that takes the
  // page over (a native modal, an aria-modal dialog, or a dialog box spanning
  // at least half the viewport). The cover check below does not use it; that
  // one goes by what is painted at each sampled point.
  const blocksPage = (node: Element, role: string): boolean => {
    const dialogLike = role === 'dialog' || role === 'alertdialog' || node.getAttribute('aria-modal') === 'true'
    if (!dialogLike) return false
    if (node.getAttribute('aria-modal') === 'true') return true
    try { if (node.matches(':modal')) return true } catch { /* Older DOM fixtures lack :modal. */ }
    const viewport = viewportSizeOf(node.ownerDocument)
    const rect = node.getBoundingClientRect()
    return rect.width * rect.height >= Math.max(1, viewport.width * viewport.height) * 0.5
  }
  const REPLACED_TAGS = new Set(['IMG', 'VIDEO', 'CANVAS', 'IFRAME', 'SVG', 'PICTURE', 'OBJECT', 'EMBED'])
  const colorPaints = (value: unknown): boolean => {
    const color = String(value || '').replace(/\s+/g, '')
    return Boolean(color) && color !== 'transparent' && !/^rgba\(\d+,\d+,\d+,0(\.0+)?\)$/.test(color)
  }
  // Whether one of the element's own text nodes has a glyph box at the point.
  // A wide transparent container with a short label paints only at the label.
  const textPaintsAt = (node: Element, x: number, y: number): boolean => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType !== 3 || !(child.textContent || '').trim()) continue
      try {
        const range = node.ownerDocument.createRange()
        range.selectNodeContents(child)
        for (const rect of Array.from(range.getClientRects())) {
          if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return true
        }
      } catch { /* no layout for text ranges here; an unmeasured label is not a cover */ }
    }
    return false
  }
  // Whether this element itself puts pixels at the point. The caller only asks
  // about elements whose box already holds the point (see `stackAt`).
  const paintsAt = (node: Element, x: number, y: number): boolean => {
    if (REPLACED_TAGS.has(tagNameOf(node))) return true
    const style = computedStyleOf(node)
    if (style) {
      if (colorPaints(style.backgroundColor)) return true
      const image = String(style.backgroundImage || '')
      if (image && image !== 'none') return true
      const filter = String((style as CSSStyleDeclaration & { backdropFilter?: string }).backdropFilter || '')
      if (filter && filter !== 'none') return true
    }
    // A native modal takes hits across the whole viewport through its backdrop.
    try {
      if (node.matches(':modal')) {
        const view = node.ownerDocument.defaultView
        const backdrop = view ? view.getComputedStyle(node, '::backdrop') : null
        if (backdrop && colorPaints(backdrop.backgroundColor)) return true
      }
    } catch { /* Older DOM fixtures lack :modal. */ }
    return textPaintsAt(node, x, y)
  }
  // Opacity applies to a whole subtree: a layer faded to nothing, and
  // everything inside it, still takes hit tests but shows what is behind it (a
  // consent layer mid-fade, a menu's invisible full-screen click catcher).
  const fadedOut = (node: Element): boolean => {
    let current: Element | null = node
    for (let depth = 0; current && depth < 256; depth += 1) {
      const style = computedStyleOf(current)
      const opacity = style ? Number.parseFloat(String(style.opacity)) : Number.NaN
      if (Number.isFinite(opacity) && opacity <= 0.01) return true
      current = composedParentOf(current)
    }
    return false
  }
  // Every element whose box holds the point, topmost first, with open shadow
  // roots expanded ahead of their host. Falls back to the single top hit where
  // `elementsFromPoint` is missing.
  const stackAt = (root: Document | ShadowRoot, x: number, y: number, depth = 0): Element[] => {
    const lookup = root as (Document | ShadowRoot) & { elementsFromPoint?: (x: number, y: number) => Element[] }
    if (typeof lookup.elementsFromPoint !== 'function') {
      const doc = (root as ShadowRoot).host ? (root as ShadowRoot).host.ownerDocument : root as Document
      const top = deepElementFromPoint(doc, x, y)
      return top ? [top] : []
    }
    const stack: Element[] = []
    for (const candidate of lookup.elementsFromPoint(x, y)) {
      if (!isElementNode(candidate) || stack.includes(candidate)) continue
      const shadow = (candidate as Element & { shadowRoot?: ShadowRoot | null }).shadowRoot
      if (shadow && depth < 16) {
        for (const inner of stackAt(shadow, x, y, depth + 1)) {
          if (inner !== candidate && !stack.includes(inner)) stack.push(inner)
        }
      }
      stack.push(candidate)
    }
    return stack
  }
  // What is painted over `target` at a point: walks the stack from the top
  // until it reaches the target (or one of its own ancestors, which paint
  // behind it). Each layer on the way is judged on its own pixels at that
  // point: a faded-out layer and an unpainted click shield are passed over, and
  // a painted one is the cover. Because every layer in the stack holds the
  // point, a small menu with an invisible full-screen catcher covers only its
  // own box, and an invisible layer inside an opaque dialog does not make the
  // dialog see-through. Layers with `pointer-events: none` never enter the
  // stack, so a purely decorative cover is not detected.
  const coverAt = (target: Element, x: number, y: number): { sampled: boolean; cover: Element | null } => {
    const stack = stackAt(target.ownerDocument, x, y)
    for (const layer of stack) {
      if (hitAccepted(target, layer)) return { sampled: true, cover: null }
      if (fadedOut(layer)) continue
      if (paintsAt(layer, x, y)) return { sampled: true, cover: layer }
    }
    return { sampled: stack.length > 0, cover: null }
  }
  // Samples the centre and four inset points of the on-screen part. The element
  // counts as covered only when every sampled point is taken by a painted
  // element outside its own subtree, so a chat bubble or sticky header over a
  // large container does not count, and a full-page interstitial does.
  // Same-origin frames are tested in their own document; a cover in a parent
  // document over the frame is not seen.
  const occlusionFor = (node: Element): { onScreen: boolean; covered: boolean; by?: string } => {
    const viewport = viewportSizeOf(node.ownerDocument)
    const rect = node.getBoundingClientRect()
    const left = Math.max(rect.left, 0)
    const top = Math.max(rect.top, 0)
    const right = Math.min(rect.right, viewport.width)
    const bottom = Math.min(rect.bottom, viewport.height)
    if (right - left <= 0 || bottom - top <= 0) return { onScreen: false, covered: false }
    const xs = [0.5, 0.25, 0.75, 0.25, 0.75]
    const ys = [0.5, 0.25, 0.25, 0.75, 0.75]
    let sampled = 0
    let cover: Element | null = null
    for (let index = 0; index < xs.length; index += 1) {
      const at = coverAt(node, left + (right - left) * xs[index], top + (bottom - top) * ys[index])
      if (!at.sampled) continue
      sampled += 1
      if (!at.cover) return { onScreen: true, covered: false }
      if (!cover) cover = at.cover
    }
    if (!sampled || !cover) return { onScreen: true, covered: false }
    return { onScreen: true, covered: true, by: elementStartTagFor(overlayContainerFor(cover)).slice(0, 160) }
  }
  // Pointer surfaces to try for an action, in order: the element, then (for
  // native check controls, whose input is routinely visually hidden behind a
  // styled label) its labels.
  const pointerCandidatesFor = (node: Element): Element[] => {
    const candidates = [node]
    if (tagNameOf(node) === 'INPUT') {
      const type = (node as HTMLInputElement).type
      if (type === 'checkbox' || type === 'radio') {
        for (const label of labelsOf(node)) if (!candidates.includes(label)) candidates.push(label)
      }
    }
    return candidates
  }
  // Top-level offset of an element's frame chain (same-origin frames only;
  // OOPIF offsets are added by the CDP layer).
  const frameOffsetFor = (node: Element) => {
    const box = boxFor(node)
    const rect = node.getBoundingClientRect()
    return { x: box.x - rect.x, y: box.y - rect.y }
  }
  // Why a target is hidden, when a collapsed container explains it: the
  // control that reveals it (aria-controls trigger or closed <details>), so the
  // caller opens the parent instead of polling a hidden element.
  const describeHiddenTarget = (node: Element) => {
    const doc = node.ownerDocument
    let current: Element | null = node
    for (let depth = 0; current && depth < 48; depth += 1) {
      if (tagNameOf(current) === 'DETAILS' && !(current as HTMLDetailsElement).open) {
        const summary = current.querySelector('summary') ?? current
        return { reason: 'closed-details', recovery: { kind: 'expand', cssPath: cssPathFor(summary), elementHtml: elementStartTagFor(summary) } }
      }
      const id = current.getAttribute('id')
      if (id) {
        const trigger = Array.from(doc.querySelectorAll('[aria-controls]')).find((candidate) => (
          (candidate.getAttribute('aria-controls') || '').split(/\s+/).includes(id) && isVisible(candidate)
        ))
        if (trigger) {
          return { reason: 'collapsed', recovery: { kind: 'expand', cssPath: cssPathFor(trigger), elementHtml: elementStartTagFor(trigger) } }
        }
      }
      current = composedParentOf(current)
    }
    return null
  }
  // True when no part of `node` is inside its viewport and nothing can scroll
  // it there: every ancestor (and the document itself) either has no overflow
  // to scroll or hides it. `resolvePointerPoint` has already tried
  // scrollIntoView at three alignments by the time this is consulted, so a
  // still-off-screen target with no scroll path is unreachable by pointer.
  const offscreenAndUnscrollable = (node: Element): boolean => {
    const doc = node.ownerDocument
    const viewport = viewportSizeOf(doc)
    const rect = node.getBoundingClientRect()
    const onScreen = rect.bottom > 0 && rect.right > 0 && rect.top < viewport.height && rect.left < viewport.width
    if (onScreen) return false
    const axes = [
      ...(rect.bottom <= 0 || rect.top >= viewport.height ? ['y'] as const : []),
      ...(rect.right <= 0 || rect.left >= viewport.width ? ['x'] as const : []),
    ]
    const clips = (style: CSSStyleDeclaration | null, axis: 'x' | 'y'): boolean => {
      const overflow = axis === 'y' ? style?.overflowY : style?.overflowX
      return overflow === 'hidden' || overflow === 'clip'
    }
    const overflows = (el: Element, axis: 'x' | 'y'): boolean => axis === 'y'
      ? el.scrollHeight > el.clientHeight + 1 : el.scrollWidth > el.clientWidth + 1
    for (const axis of axes) {
      let current: Element | null = composedParentOf(node)
      for (let depth = 0; current && depth < 64; depth += 1) {
        if (current === doc.documentElement || current === doc.body) break
        if (!clips(computedStyleOf(current), axis) && overflows(current, axis)) return false
        current = composedParentOf(current)
      }
      const html = doc.documentElement
      const rootHidden = clips(computedStyleOf(html), axis) || (doc.body && clips(computedStyleOf(doc.body), axis))
      if (!rootHidden && overflows(doc.scrollingElement || html, axis)) return false
    }
    return true
  }

  // Finds a pointer point for `node`: the first surface with an on-screen
  // fragment whose deep hit test is accepted. Retries alternate scroll
  // alignments before giving up (a sticky header/footer may clear the point at
  // another scroll position). Returns the top-level point plus the surface box.
  const resolvePointerPoint = (
    node: Element,
    surfaces: Element[],
    checkHit: boolean,
  ): { ok: true; point: { x: number; y: number }; box: { x: number; y: number; width: number; height: number } } | { ok: false; error: string; hitTarget: ReturnType<typeof describeHitTarget> | null } => {
    let lastError = 'element is outside the viewport'
    let lastHit: Element | null = null
    const attempt = () => {
      for (const surface of surfaces) {
        const local = visibleLocalPointFor(surface)
        if (!local) continue
        const offset = frameOffsetFor(surface)
        const point = { x: local.x + offset.x, y: local.y + offset.y }
        if (!checkHit) return { ok: true as const, point, box: boxFor(surface) }
        const hit = deepElementFromPoint(surface.ownerDocument, local.x, local.y)
        if (!hit) {
          lastError = 'element does not receive pointer events at the click point; no element is hit'
          lastHit = null
          continue
        }
        if (hitAccepted(node, hit) || (surface !== node && hitAccepted(surface, hit))) {
          return { ok: true as const, point, box: boxFor(surface) }
        }
        lastError = `element does not receive pointer events at the click point; ${elementStartTagFor(hit).slice(0, 160)} intercepts the click`
        lastHit = hit
      }
      return null
    }
    let found = attempt()
    if (!found) {
      const scrollable = node as HTMLElement
      for (const block of ['start', 'end', 'center'] as const) {
        if (typeof scrollable.scrollIntoView === 'function') {
          scrollable.scrollIntoView({ block, inline: 'center', behavior: 'auto' })
        }
        found = attempt()
        if (found) break
      }
    }
    if (found) return found
    return { ok: false as const, error: lastError, hitTarget: lastHit ? describeHitTarget(lastHit) : null }
  }
  type PrepOptions = {
    focus?: boolean
    deferInput?: boolean
    recoverOffscreen?: boolean
    keyboard?: boolean
    force?: boolean
    requireEnabled?: boolean
    checkHitTarget?: boolean
    waitForStable?: boolean
    /**
     * What `{ force: true }` does when the pointer path is blocked (covered,
     * hidden, off screen): act on the element programmatically instead of
     * dispatching a real click onto whatever covers it. 'click' →
     * element.click() on the nearest interactive owner, 'focus' → focus() the
     * element (text input), 'none' → fall back to the centre point.
     */
    forceDispatch?: 'click' | 'focus' | 'none'
  }
  const hasExplicitRef = (descriptor: LocatorDescriptor): boolean => descriptor.kind === 'ref' || Boolean(descriptor.base && hasExplicitRef(descriptor.base)) || Boolean(descriptor.has && hasExplicitRef(descriptor.has))
  const renderedSurfaceFor = (element: Element): Element => {
    const style = computedStyleOf(element)
    if (!style || style.display !== 'contents') return element
    const queue: Element[] = Array.from(element.children)
    for (let index = 0; index < queue.length && index < 200; index += 1) {
      const candidate = queue[index]
      const candidateStyle = computedStyleOf(candidate)
      if (!candidateStyle) continue
      if (candidateStyle.display === 'contents') {
        queue.push(...Array.from(candidate.children))
        continue
      }
      if (!passesStyleVisibility(candidate, candidateStyle)) {
        // Hidden but laid out: a descendant may be the visible part.
        if (candidateStyle.visibility !== 'visible') queue.push(...Array.from(candidate.children))
        continue
      }
      const rect = candidate.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) return candidate
    }
    return element
  }
  // The tree gives a display:contents element a ref when a descendant draws,
  // also behind a hidden wrapper that a deeper node re-shows. isVisible stops at
  // such a wrapper, so the action gate asks the same question the tree did.
  const isVisibleOrRendersThrough = (element: Element) => isVisible(element) || renderedSurfaceFor(element) !== element
  const performLocatorPrep = async (descriptor: LocatorDescriptor, options: PrepOptions = {}) => {
    const target = resolveActionTarget(descriptor)
    if (target.ok !== true) return { ...target, retryable: target.matchCount === 0 && !hasExplicitRef(descriptor) }
    const node = target.node
    if (!node) return { ok: false, error: 'element not found', matchCount: 0 }
    if (options.keyboard) {
      if (isDisabled(node)) return { ok: false, error: 'element is not enabled' }
      if (!isVisibleOrRendersThrough(node) || node.closest('[inert]')) return { ok: false, error: 'element is not visible or is inert' }
      const modal = Array.from(node.ownerDocument.querySelectorAll('dialog[open], [aria-modal="true"]')).find(el => {
        let nativeModal = false
        try { nativeModal = el.matches(':modal') } catch { /* Older DOM fixtures lack :modal. */ }
        return (nativeModal || el.getAttribute('aria-modal') === 'true') && isVisible(el) && !el.contains(node)
      })
      if (modal) return { ok: false, error: 'a modal dialog blocks keyboard focus; dismiss it first' }
      const box = boxFor(node)
      return { ok: true, preparedRef: axRefFor(node), point: pointForBox(box), box, nodeId: nodeIdFor(node) }
    }
    scrollNodeIntoViewIfNeeded(node)
    let box = options.waitForStable ? await waitForStableBox(node) : boxFor(node)
    const metadata = {
      matchCount: target.matchCount,
      visibleMatchCount: target.visibleMatchCount,
      box,
      nodeId: nodeIdFor(node),
    }
    const reanchoredInfo = (target as { reanchored?: AxRefReanchor }).reanchored ?? takeRecentReanchor(descriptor)
    const describeNode = () => ({
      nodeId: nodeIdFor(node),
      preparedRef: axRefFor(node),
      role: roleFor(node),
      name: accessibleNameFor(node).slice(0, 200),
      elementHtml: elementStartTagFor(node),
      matchCount: target.matchCount,
      visibleMatchCount: target.visibleMatchCount,
      // The ref's original node was replaced by a re-render and the action
      // landed on its equivalent; surfaced so the trace shows the re-find.
      ...(reanchoredInfo ? { reanchored: reanchoredInfo } : {}),
    })
    // Pointer surfaces: the element, then its labels for native check controls.
    const candidates = pointerCandidatesFor(node)
    const visibleSurfaces = candidates.filter((candidate) => isVisibleOrRendersThrough(candidate))
    if (!options.force && visibleSurfaces.length === 0) {
      const hiddenTarget = describeHiddenTarget(node)
      return { ok: false, error: 'element is not visible', ...(hiddenTarget ? { hiddenTarget } : {}), ...metadata }
    }
    // A display:contents element is visible through its children but has no box
    // to click: aim at its first rendered descendant, which is inside it.
    const surface = renderedSurfaceFor(visibleSurfaces[0] ?? node)
    if (surface !== node) box = options.waitForStable ? await waitForStableBox(surface) : boxFor(surface)
    if (!options.force && (box.width <= 0 || box.height <= 0)) {
      return { ok: false, error: 'element does not have a clickable bounding box', ...metadata, box }
    }
    if (options.requireEnabled && isDisabled(node)) return { ok: false, error: 'element is not enabled', ...metadata }
    const surfaces = (visibleSurfaces.length ? visibleSurfaces : [node]).map((candidate) => renderedSurfaceFor(candidate))
    // The hit test runs even under force: a forced click on a reachable target
    // is a normal pointer click, and only a blocked one falls back to the
    // in-page dispatch below.
    const resolved = resolvePointerPoint(node, surfaces, options.checkHitTarget === true)
    if (resolved.ok !== true) {
      // Off screen with nothing that can scroll it in (a modal taller than the
      // 640 px letterbox while the document is scroll-locked, a sticky footer
      // below the fold): the pointer path is impossible, not blocked by a
      // cover. Act on the element programmatically, the way a forced action
      // does, and say so in the result rather than reporting "outside the
      // viewport" and leaving the model to discover `force` by itself.
      if (!options.force && options.recoverOffscreen && resolved.error === 'element is outside the viewport' && offscreenAndUnscrollable(node)) {
        const dispatch = options.forceDispatch ?? 'click'
        const recovery = [{ kind: 'offscreen-programmatic-dispatch', cssPath: cssPathFor(node), elementHtml: elementStartTagFor(node), detail: `target is outside the ${viewportSizeOf(node.ownerDocument).height}px viewport and no ancestor can scroll it into view; ${dispatch === 'focus' ? 'focused' : 'clicked'} the element programmatically` }]
        if (options.deferInput) return { ok: true, deferredInput: dispatch, recovery, ...describeNode(), box, point: pointForBox(box) }
        const owner = closestHitOwner(node) ?? node
        if (dispatch === 'click') {
          const clickable = owner as HTMLElement
          if (typeof clickable.focus === 'function') clickable.focus()
          if (typeof clickable.click === 'function') clickable.click()
          return { ok: true, dispatched: true, recovery, ...describeNode(), box, point: pointForBox(box) }
        }
        if (dispatch === 'focus') {
          const focusable = node as HTMLElement
          if (typeof focusable.focus === 'function') focusable.focus()
          return { ok: true, dispatched: true, recovery, ...describeNode(), box, point: pointForBox(box) }
        }
      }
      if (!options.force) {
        // A dismissable overlay (or an overlay iframe) will not clear by waiting;
        // fail the settle loop now so the page session can run its dismiss
        // recovery instead of burning the actionability budget first.
        const recoveryKind = resolved.hitTarget && resolved.hitTarget.recovery ? resolved.hitTarget.recovery.kind : ''
        const retryable = recoveryKind === 'dismiss' || recoveryKind === 'frame' ? { retryable: false } : {}
        return { ok: false, error: resolved.error, ...(resolved.hitTarget ? { hitTarget: resolved.hitTarget } : {}), ...retryable, ...metadata }
      }
      // Forced and the pointer path is blocked: act on the element itself. A
      // real click at the point would land on the cover, never on the target.
      if (options.deferInput) return { ok: true, deferredInput: options.forceDispatch, ...describeNode(), box, point: pointForBox(box) }
      const owner = closestHitOwner(node) ?? node
      if (options.forceDispatch === 'click') {
        const clickable = owner as HTMLElement
        if (typeof clickable.focus === 'function') clickable.focus()
        if (typeof clickable.click === 'function') clickable.click()
        return { ok: true, dispatched: true, ...describeNode(), box, point: pointForBox(box) }
      }
      if (options.forceDispatch === 'focus') {
        const focusable = node as HTMLElement
        if (typeof focusable.focus === 'function') focusable.focus()
        return { ok: true, dispatched: true, ...describeNode(), box, point: pointForBox(box) }
      }
    }
    const point = resolved.ok === true ? resolved.point : pointForBox(box)
    const surfaceBox = resolved.ok === true ? resolved.box : box
    const focusable = node as Element & { focus?: () => void }
    if (!options.deferInput && options.focus && typeof focusable.focus === 'function') focusable.focus()
    return {
      ok: true,
      ...describeNode(),
      box: surfaceBox,
      point,
    }
  }
  // Inlined, byte-equivalent copy of page-session/settle-loop.ts. This factory
  // ships via Function.prototype.toString(), so it cannot import that module;
  // settle-loop.test.ts asserts behavioural parity to prevent drift.
  const sleepInPage = (ms: number) => new Promise<void>((resolvePromise) => {
    window.setTimeout(resolvePromise, ms > 0 ? ms : 0)
  })
  const isFatalPrepError = (result: { ok?: boolean; error?: unknown; matchCount?: number; retryable?: boolean } | null | undefined) => {
    if (!result || typeof result !== 'object') return true
    if (result.ok === true) return false
    if (result.retryable === false) return true
    if (result.matchCount === 0) return result.retryable !== true
    const error = typeof result.error === 'string' ? result.error : ''
    if (error.indexOf('strict mode violation') === 0) return true
    if (error.indexOf('element not found') === 0) return result.retryable !== true
    if (error === 'element is not attached to the DOM') return true
    return false
  }
  const runSettleLoop = async (options: {
    probe: () => Promise<Record<string, unknown>> | Record<string, unknown>
    timeoutMs: number
    pollMs: number
    now: () => number
    wait: (ms: number) => Promise<void>
    hiddenGraceMs?: number
  }): Promise<Record<string, unknown>> => {
    const { probe, timeoutMs, pollMs, now, wait } = options
    const hiddenGraceMs = typeof options.hiddenGraceMs === 'number' && options.hiddenGraceMs > 0 ? options.hiddenGraceMs : 0
    const startedAt = now()
    let last = await probe()
    if (last && last.ok === true) return last
    if (isFatalPrepError(last)) return last
    const budget = timeoutMs > 0 ? timeoutMs : 0
    if (budget <= 0) return last
    const deadline = startedAt + budget
    while (now() < deadline) {
      await wait(pollMs > 0 ? pollMs : 0)
      last = await probe()
      if (last && last.ok === true) return last
      if (isFatalPrepError(last)) return last
      // A target still hidden after the grace almost never appears by waiting
      // longer (eval data Sep 26–29 2026: no successful action waited between
      // 2.5 s and 5 s for visibility): give up with the reveal hint instead of
      // burning the rest of the budget.
      if (hiddenGraceMs > 0 && typeof last.error === 'string' && last.error.indexOf('element is not visible') === 0 && now() - startedAt >= hiddenGraceMs) {
        return { ...last, ok: false, error: `Timed out after ${now() - startedAt}ms waiting for element to be actionable: ${last.error}` }
      }
    }
    const cause = last && typeof last.error === 'string' ? last.error : 'element not actionable'
    return { ...last, ok: false, error: `Timed out after ${budget}ms waiting for element to be actionable: ${cause}` }
  }
  // 2.5 s: above every visibility wait a successful action took in the full-budget
  // eval runs (max 2.4 s, 15 of 3,248 actions >1.5 s), well below the 5 s default.
  const HIDDEN_TARGET_GRACE_MS = 2_500
  const performLocatorActionable = (
    descriptor: LocatorDescriptor,
    options: PrepOptions,
    settle: { timeoutMs: number; pollMs: number },
  ) => runSettleLoop({
    probe: () => performLocatorPrep(descriptor, options) as Promise<Record<string, unknown>>,
    timeoutMs: settle.timeoutMs,
    pollMs: settle.pollMs,
    now: () => Date.now(),
    wait: sleepInPage,
    hiddenGraceMs: HIDDEN_TARGET_GRACE_MS,
  })
  const selectModernControlOption = (controlMatcher: TextMatcher, optionMatcher: TextMatcher) => {
    const clickNode = (node: Element) => {
      const element = node as HTMLElement
      if (typeof element.scrollIntoView === 'function') element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'auto' })
      element.click()
    }
    const controlSelector = [
      'select',
      '[role="combobox"]',
      '[role="listbox"]',
      '[role="menu"]',
      '[aria-haspopup]',
      '[aria-controls]',
      'button',
      'input',
      '[role="button"]',
    ].join(',')
    const controls = Array.from(document.querySelectorAll(controlSelector))
      .filter((node) => node instanceof Element && isVisible(node))
      .filter((node) => matchesMatcher(accessibleNameFor(node), controlMatcher) || matchesMatcher(node.textContent || '', controlMatcher))
    const control = controls[0] as HTMLElement | undefined
    if (!control) {
      return { ok: false, error: 'control not found' }
    }
    const controlRole = roleFor(control)
    if (control.tagName.toLowerCase() === 'select') {
      const select = control as HTMLSelectElement
      const option = Array.from(select.options).find((candidate) => (
        matchesMatcher(candidate.textContent || candidate.label || '', optionMatcher) ||
        matchesMatcher(candidate.value || '', optionMatcher)
      ))
      if (!option) {
        return { ok: false, error: 'option not found', controlNodeId: nodeIdFor(control), controlRole }
      }
      if (option.disabled || (option.parentElement instanceof HTMLOptGroupElement && option.parentElement.disabled)) {
        return { ok: false, error: 'option is disabled', controlNodeId: nodeIdFor(control), controlRole }
      }
      option.selected = true
      select.value = option.value
      select.dispatchEvent(new Event('input', { bubbles: true }))
      select.dispatchEvent(new Event('change', { bubbles: true }))
      return {
        ok: true,
          mode: 'native-select',
          controlNodeId: nodeIdFor(control),
          controlRole,
          controlElementHtml: elementStartTagFor(control),
          optionText: clean(option.textContent || option.label || ''),
        }
    }
    clickNode(control)
    return new Promise((resolvePromise) => {
      setTimeout(() => {
        const scopes: ParentNode[] = [document]
        const controlledId = control.getAttribute('aria-controls')
        if (controlledId) {
          const controlled = document.getElementById(controlledId)
          if (controlled) scopes.unshift(controlled)
        }
        if (control.parentElement) scopes.push(control.parentElement)
        const optionSelector = [
          '[role="option"]',
          '[role="menuitem"]',
          '[role="menuitemcheckbox"]',
          '[role="menuitemradio"]',
          '[data-radix-collection-item]',
          '[data-value]',
          'li',
          'button',
        ].join(',')
        const seen = new Set<Element>()
        const options: Element[] = []
        for (const scope of scopes) {
          for (const node of Array.from(scope.querySelectorAll(optionSelector))) {
            if (!(node instanceof Element) || node === control || seen.has(node) || !isVisible(node)) continue
            seen.add(node)
            options.push(node)
          }
        }
        const option = options.find((candidate) => (
          matchesMatcher(accessibleNameFor(candidate), optionMatcher) ||
          matchesMatcher(candidate.textContent || '', optionMatcher) ||
          matchesMatcher(candidate.getAttribute('data-value') || '', optionMatcher)
        )) as HTMLElement | undefined
        if (!option) {
          resolvePromise({ ok: false, error: 'option not found', controlNodeId: nodeIdFor(control), controlRole })
          return
        }
        clickNode(option)
        option.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window }))
        option.dispatchEvent(new Event('change', { bubbles: true }))
        resolvePromise({
          ok: true,
          mode: controlRole === 'menu' ? 'menu' : 'custom-control',
          controlNodeId: nodeIdFor(control),
          controlRole,
          controlElementHtml: elementStartTagFor(control),
          optionNodeId: nodeIdFor(option),
          optionElementHtml: elementStartTagFor(option),
          optionText: clean(option.textContent || accessibleNameFor(option), 160),
        })
      }, 80)
    })
  }
  // Reviewer context for a locator operation: how many elements the locator
  // resolved to and where the first ones sat (on screen, covered, off screen,
  // hidden). Bounded: the box and style lookups cost microseconds, the hit
  // test ~0.2 ms on a large document, so only the listed elements get one.
  const REVIEW_COUNT_LIMIT = 200
  const REVIEW_LIST_LIMIT = 12
  const describeReviewTargets = (nodes: Element[]) => {
    try {
      const counts: Record<string, number> = {}
      const matches: Array<Record<string, unknown>> = []
      const counted = Math.min(nodes.length, REVIEW_COUNT_LIMIT)
      for (let index = 0; index < counted; index += 1) {
        const node = nodes[index]
        const rect = node.getBoundingClientRect()
        const viewport = viewportSizeOf(node.ownerDocument)
        const listed = matches.length < REVIEW_LIST_LIMIT
        let visibility = listed ? 'visible' : 'unverified'
        if (!isVisible(node)) {
          visibility = 'hidden'
        } else if (rect.bottom <= 0 || rect.right <= 0 || rect.top >= viewport.height || rect.left >= viewport.width) {
          visibility = 'offscreen'
        } else if (listed) {
          const x = Math.min(viewport.width - 1, Math.max(0, rect.left + rect.width / 2))
          const y = Math.min(viewport.height - 1, Math.max(0, rect.top + rect.height / 2))
          const hit = deepElementFromPoint(node.ownerDocument, x, y)
          if (!hit || !(composedContains(node, hit) || composedContains(hit, node))) visibility = 'covered'
        }
        counts[visibility] = (counts[visibility] ?? 0) + 1
        if (!listed) continue
        const walker = node.ownerDocument.createTreeWalker(node, 4 /* NodeFilter.SHOW_TEXT */)
        let text = ''
        for (let visited = 0; visited < 60 && text.length < 80 && walker.nextNode(); visited += 1) {
          const piece = clean(walker.currentNode.nodeValue, 120)
          if (piece) text += (text ? ' ' : '') + piece
        }
        const tag = node.tagName.toLowerCase()
        matches.push({
          text: text.length > 80 ? `${text.slice(0, 80)}...` : text,
          path: node.id ? `${tag}#${node.id}` : tag,
          rect: rect.width > 0 || rect.height > 0
            ? { x: Math.round(rect.left), y: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height) }
            : null,
          visibility,
        })
      }
      const root = document.documentElement
      return {
        viewport: {
          width: window.innerWidth,
          height: window.innerHeight,
          scrollX: Math.round(window.scrollX),
          scrollY: Math.round(window.scrollY),
          documentWidth: root ? root.scrollWidth : 0,
          documentHeight: root ? root.scrollHeight : 0,
        },
        read: { total: nodes.length, counted, counts, matches },
      }
    } catch {
      return null
    }
  }
  // `payload.__review` asks for that context on this operation's own reply, as
  // `{ __radiusReview, value }`, measured before the operation runs (some
  // reads scroll: boundingBox, scrollIntoViewIfNeeded).
  // Reads whose Playwright contract requires an element (isVisible/isHidden/
  // count/all stay permissive: they answer about absence).
  const READ_VERBS_NEEDING_TARGET = new Set([
    'innerText', 'textContent', 'textSnapshot', 'innerHTML', 'inputValue', 'getAttribute', 'selectedValues',
    'boundingBox', 'computedStyle', 'ariaRole', 'ariaSnapshot', 'isChecked', 'isEditable', 'isEnabled', 'isDisabled',
    'isFocused', 'isInViewport', 'selectText', 'dispatchEvent', 'focus', 'blur', 'scrollIntoViewIfNeeded',
  ])
  const performLocatorAction = async (
    descriptor: LocatorDescriptor,
    action: string,
    payload: Record<string, unknown> = {},
  ) => {
    const probe = { attempts: 0, succeeded: 0 }
    const previousProbe = axRecoveryProbe
    let nodes: Element[]
    try {
      axRecoveryProbe = probe
      nodes = resolve(document, descriptor)
    } finally { axRecoveryProbe = previousProbe }
    const value = payload.__review !== true
      ? await dispatchLocatorAction(descriptor, action, payload, nodes)
      : { __radiusReview: describeReviewTargets(nodes), value: await dispatchLocatorAction(descriptor, action, payload, nodes) }
    return payload.__telemetry === true ? { __radiusTelemetry: probe, value } : value
  }
  const dispatchLocatorAction = async (
    descriptor: LocatorDescriptor,
    action: string,
    payload: Record<string, unknown>,
    nodes: Element[],
  ) => {
    const first = nodes[0] as HTMLElement | undefined
    // Element reads on a miss used to return null, which the facade turned into
    // a bare "could not resolve a matching element." — no hidden-match, index-
    // range or candidate detail. Route them through the same no-match
    // description as actions (WebMD nth(20), Dillards "Shopping Bag" read).
    if (!first && READ_VERBS_NEEDING_TARGET.has(action)) return describeNoMatch(descriptor)
    switch (action) {
      case 'snapshotTargets': {
        // Capture identity and label together, before crossing an async boundary.
        // A group's aggregate text must never compete with its concrete rows.
        const candidates = nodes.filter(isVisible)
        const leaves = payload.options === true
          ? candidates.filter(node => !candidates.some(other => other !== node && node.contains(other)))
          : candidates
        return leaves.map(node => {
          const link = node.closest('a[href]') || node.querySelector('a[href]')
          const href = link?.getAttribute('href') || ''
          return {
            ref: axRefFor(node), documentToken: documentTokenFor(node.ownerDocument),
            text: renderedTextFor(node), role: roleFor(node), disabled: isDisabled(node),
            href: href && !href.startsWith('#') && !/^javascript:/i.test(href) ? href : undefined,
          }
        })
      }
      case 'count':
        return nodes.length
      case 'allTextContents':
        return nodes.map((node) => readText(node).textContent)
      case 'innerText': {
        if (!first) return null
        const text = readText(first).innerText
        return text === null ? { ok: false, error: 'innerText is unavailable on this element; use textContent for DOM text.', matchCount: 1 } : text
      }
      case 'textContent':
        return first ? readText(first).textContent : null
      case 'textSnapshot': {
        if (!first) return null
        const capture = captureSource(first)
        if (capture.evidence) capture.evidence.identity = { documentToken: documentTokenFor(first.ownerDocument), ref: axRefFor(first) }
        return capture
      }
      case 'getAttribute':
        return first ? first.getAttribute(String(payload.name || '')) : { ok: false, error: 'element not found', matchCount: 0 }
      case 'isVisible':
        return first ? isVisible(first) : false
      case 'isHidden':
        return first ? !isVisible(first) : true
      case 'isEnabled':
        return first ? !isDisabled(first) : false
      case 'isDisabled':
        return first ? isDisabled(first) : false
      case 'isEditable':
        return first ? elementState(first, 'editable').matches : false
      case 'inputValue': {
        if (!first) return null
        const field = first as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
        return typeof field.value === 'string' ? field.value : null
      }
      case 'innerHTML':
        return first ? first.innerHTML : null
      case 'blur':
        if (!first || typeof (first as HTMLElement).blur !== 'function') return false
        ;(first as HTMLElement).blur()
        return true
      case 'selectText': {
        if (!first) return false
        const field = first as HTMLInputElement | HTMLTextAreaElement
        if (typeof field.select === 'function') { field.focus(); field.select(); return true }
        const selection = window.getSelection()
        if (!selection) return false
        const range = document.createRange()
        range.selectNodeContents(first)
        selection.removeAllRanges()
        selection.addRange(range)
        return true
      }
      case 'dispatchEvent': {
        if (!first) return false
        const type = String(payload.type || '')
        if (!type) return false
        const init = payload.init && typeof payload.init === 'object' ? payload.init as Record<string, unknown> : {}
        const eventInit = { bubbles: true, cancelable: true, composed: true, ...init }
        let event: Event
        if (/^(click|dblclick|mouse|pointer|contextmenu)/.test(type)) event = new MouseEvent(type, eventInit)
        else if (/^key/.test(type)) event = new KeyboardEvent(type, eventInit)
        else if (/^(input|change)$/.test(type)) event = new Event(type, eventInit)
        else if (typeof CustomEvent === 'function' && 'detail' in init) event = new CustomEvent(type, eventInit)
        else event = new Event(type, eventInit)
        return first.dispatchEvent(event)
      }
      case 'isFocused': {
        if (!first) return false
        let active: Element | null = document.activeElement
        while (active && active.shadowRoot && active.shadowRoot.activeElement) active = active.shadowRoot.activeElement
        return active === first
      }
      case 'occlusion':
        return first ? occlusionFor(first) : { onScreen: false, covered: false }
      case 'isInViewport': {
        if (!first) return false
        const ratio = typeof payload.ratio === 'number' ? payload.ratio : 0
        const rect = first.getBoundingClientRect()
        if (rect.width === 0 || rect.height === 0) return false
        const vw = window.innerWidth || document.documentElement.clientWidth
        const vh = window.innerHeight || document.documentElement.clientHeight
        const ix = Math.max(0, Math.min(rect.right, vw) - Math.max(rect.left, 0))
        const iy = Math.max(0, Math.min(rect.bottom, vh) - Math.max(rect.top, 0))
        const visibleRatio = (ix * iy) / (rect.width * rect.height)
        return ratio > 0 ? visibleRatio >= ratio : visibleRatio > 0
      }
      case 'computedStyle':
        return first ? getComputedStyle(first).getPropertyValue(String(payload.name || '')) : null
      case 'ariaRole':
        return first ? roleFor(first) || null : null
      case 'selectedValues': {
        if (!first) return null
        const select = first as HTMLSelectElement
        if (select.tagName === 'SELECT') return Array.from(select.selectedOptions).map((option) => option.value)
        const value = (first as HTMLInputElement).value
        return typeof value === 'string' ? [value] : null
      }
      case 'ariaSnapshot': {
        if (!first) return null
        const snapshot = axSnapshot({ root: axRefFor(first), mode: 'full', maxChars: Number(payload.maxChars) || 8_000 })
        return snapshot.text
      }
      case 'allInnerTexts': {
        const texts = nodes.map((node) => readText(node).innerText)
        if (texts.some((text) => text === null)) throw new Error('innerText is unavailable on a matched element; use allTextContents for DOM text.')
        return texts
      }
      case 'focus':
        if (!first || typeof first.focus !== 'function') return false
        scrollNodeIntoViewIfNeeded(first)
        first.focus()
        return true
      case 'scrollIntoViewIfNeeded':
        if (!first) return false
        return scrollNodeIntoViewIfNeeded(first)
      case 'boundingBox':
        if (!first) return null
        return scrollNodeIntoViewIfNeeded(first)
      case 'keyboardPrep':
        return performLocatorActionable(descriptor, { keyboard: true }, { timeoutMs: Number(payload.settleTimeoutMs) || 0, pollMs: 100 })
      case 'focusPrepared':
      case 'clickPrepared': {
        const node = axNodeForRef(String(payload.preparedRef || '')) as HTMLElement | null
        if (!node) return { ok: false, error: 'prepared element is no longer attached; observe and reacquire it' }
        if (isDisabled(node)) return { ok: false, error: 'element is not enabled' }
        if (action === 'focusPrepared') {
          const ready = await performLocatorPrep({ kind: 'ref', value: String(payload.preparedRef) }, { keyboard: true })
          if (ready.ok !== true) return ready
        }
        node.focus()
        if (action === 'clickPrepared') (closestHitOwner(node) as HTMLElement || node).click()
        else {
          const active = node.getRootNode() as Document | ShadowRoot
          if (active.activeElement !== node && !(payload.allowDescendantFocus === true && node.contains(active.activeElement))) {
            // A canvas/grid/container can own keyboard handlers without being
            // in the tab order. Chromium blurs it if tabindex is removed
            // before input lands; restore on blur instead. -1 adds no tab stop.
            if (payload.allowDescendantFocus === true && !node.hasAttribute('tabindex')) {
              node.setAttribute('tabindex', '-1')
              const restore = () => {
                // Do not overwrite a tabindex the application's handlers set.
                if (node.getAttribute('tabindex') === '-1') node.removeAttribute('tabindex')
                node.removeEventListener('blur', restore)
              }
              node.addEventListener('blur', restore, { once: true })
              node.focus()
              if (active.activeElement !== node) restore()
            }
            if (active.activeElement !== node) return { ok: false, error: 'target did not receive keyboard focus' }
          }
          // Focusing an element must also focus its same-origin frame chain.
          let frameWindow = node.ownerDocument.defaultView
          while (frameWindow?.frameElement) {
            const frame = frameWindow.frameElement
            if (frame.ownerDocument.activeElement !== frame) return { ok: false, error: 'target frame did not receive keyboard focus' }
            frameWindow = frame.ownerDocument.defaultView
          }
        }
        return { ok: true }
      }
      case 'clickPrep':
      case 'dblclickPrep':
        return performLocatorActionable(descriptor, {
          deferInput: payload.deferInput === true,
          checkHitTarget: true,
          focus: action === 'clickPrep' || action === 'dblclickPrep',
          force: payload.force === true,
          requireEnabled: true,
          waitForStable: true,
          forceDispatch: 'click',
          recoverOffscreen: action === 'clickPrep',
        }, {
          timeoutMs: Number(payload.settleTimeoutMs) || 0,
          pollMs: 100,
        })
      case 'hoverPrep':
        return performLocatorActionable(descriptor, {
          deferInput: payload.deferInput === true,
          checkHitTarget: true,
          focus: false,
          force: payload.force === true,
          requireEnabled: false,
          waitForStable: true,
          forceDispatch: 'none',
        }, {
          timeoutMs: Number(payload.settleTimeoutMs) || 0,
          pollMs: 100,
        })
      case 'checkedStateInfo': {
        const target = resolveActionTarget(descriptor)
        if (target.ok !== true || !target.node) return { ...target, retryable: target.matchCount === 0 && !hasExplicitRef(descriptor) }
        // The clicked node is often not the state holder: a styled <span> or
        // <label> wrapping a visually hidden <input>, a <div> whose checkable
        // ancestor carries aria-checked, a widget that reflects state in
        // data-state/data-checked. Read the state where it lives and say where
        // it was read from; 'unknown' when no readable source exists, so the
        // caller reports an unverified postcondition instead of "not checked".
        const read = readCheckableState(target.node)
        const isRadio = (tagNameOf(read.source) === 'INPUT' && (read.source as HTMLInputElement).type === 'radio') || roleFor(read.source) === 'radio'
        return {
          ok: true,
          state: read.state,
          via: read.via,
          isRadio,
          matchCount: nodes.length,
          ...(target.reanchored ? { reanchored: target.reanchored } : {}),
        }
      }
      // Why a frame-scoped locator matched nothing: frames whose document is
      // still the initial about:blank / loading (`pending`) or already lives in
      // another process (`opaque`) will resolve later, so the caller retries
      // instead of treating the miss as final.
      case 'frameScopeState': {
        const frameSelectors = Array.isArray(payload.frameSelectors) ? payload.frameSelectors.map(String) : []
        let scopes: ParentNode[] = [document]
        let frames = 0
        let pending = 0
        let opaque = 0
        for (const frameSelector of frameSelectors) {
          const nextScopes: ParentNode[] = []
          for (const frameScope of scopes) {
            for (const frame of queryAllDeep(frameScope, frameSelector)) {
              if (tagNameOf(frame) !== 'IFRAME' && tagNameOf(frame) !== 'FRAME') continue
              frames += 1
              let frameDocument: Document | null = null
              try {
                frameDocument = (frame as HTMLIFrameElement).contentDocument
              } catch {
                frameDocument = null
              }
              if (!frameDocument) {
                opaque += 1
                continue
              }
              const src = frame.getAttribute('src') || ''
              const placeholder = frameDocument.URL === 'about:blank' && src !== '' && !/^about:blank/.test(src)
              if (frameDocument.readyState === 'loading' || placeholder) pending += 1
              else nextScopes.push(frameDocument)
            }
          }
          scopes = nextScopes
          if (scopes.length === 0) break
        }
        return { frames, pending, opaque }
      }
      case 'describeTarget': {
        if (!first) return { ok: false, error: 'element not found', matchCount: 0 }
        const box = boxFor(first)
        return {
          ok: true,
          nodeId: nodeIdFor(first),
          role: roleFor(first),
          name: accessibleNameFor(first).slice(0, 200),
          elementHtml: elementStartTagFor(first),
          matchCount: nodes.length,
          visibleMatchCount: isVisible(first) ? 1 : 0,
          box,
          point: pointForBox(box),
        }
      }
      case 'fillPrep': {
        if (first && tagNameOf(first) === 'INPUT' && (first as HTMLInputElement).type === 'range') {
          return { ok: false, error: 'fill does not support range inputs; use press("Home"), press("End"), or Arrow keys and verify inputValue()', retryable: false }
        }
        const prepared = await performLocatorActionable(descriptor, {
          deferInput: payload.deferInput === true,
          checkHitTarget: true,
          focus: true,
          force: payload.force === true,
          requireEnabled: true,
          waitForStable: true,
          forceDispatch: 'focus',
          recoverOffscreen: true,
        }, {
          timeoutMs: Number(payload.settleTimeoutMs) || 0,
          pollMs: 100,
        })
        if (!prepared || prepared.ok !== true) return prepared
        const target = resolveActionTarget(descriptor)
        const node = target.ok === true ? target.node : null
        if (!node) return { ok: false, error: 'element not found', matchCount: 0 }
        const editable = elementState(node, 'editable')
        if (!editable.matches) {
          return { ok: false, error: editable.received === 'disabled' ? 'element is not enabled' : 'element is not editable' }
        }
        return prepared
      }
      case 'dragAndDrop': {
        if (!first) return { ok: false, error: 'source not found' }
        const targetDescriptor = payload.targetDescriptor as LocatorDescriptor
        const target = targetDescriptor ? resolve(document, targetDescriptor)[0] as HTMLElement | undefined : undefined
        if (!target) return { ok: false, error: 'target not found' }
        const sourceBox = scrollNodeIntoViewIfNeeded(first)
        const targetBox = scrollNodeIntoViewIfNeeded(target)
        const dataTransfer = new DataTransfer()
        const eventInit = {
          bubbles: true,
          cancelable: true,
          view: window,
          dataTransfer,
          clientX: sourceBox.x + sourceBox.width / 2,
          clientY: sourceBox.y + sourceBox.height / 2,
        }
        first.dispatchEvent(new DragEvent('dragstart', eventInit))
        target.dispatchEvent(new DragEvent('dragenter', {
          ...eventInit,
          clientX: targetBox.x + targetBox.width / 2,
          clientY: targetBox.y + targetBox.height / 2,
        }))
        target.dispatchEvent(new DragEvent('dragover', {
          ...eventInit,
          clientX: targetBox.x + targetBox.width / 2,
          clientY: targetBox.y + targetBox.height / 2,
        }))
        const dropped = target.dispatchEvent(new DragEvent('drop', {
          ...eventInit,
          clientX: targetBox.x + targetBox.width / 2,
          clientY: targetBox.y + targetBox.height / 2,
        }))
        first.dispatchEvent(new DragEvent('dragend', {
          ...eventInit,
          clientX: targetBox.x + targetBox.width / 2,
          clientY: targetBox.y + targetBox.height / 2,
        }))
        return {
          ok: true,
          mode: 'synthetic',
          dropDefaultPrevented: !dropped,
          sourceBox,
          targetBox,
        }
      }
      case 'fill':
      case 'clear':
      case 'replaceText': {
        if (!first) return { ok: false, error: 'element not found', matchCount: 0 }
        const editable = elementState(first, 'editable')
        if (!editable.matches) {
          return { ok: false, error: editable.received === 'disabled' ? 'element is not enabled' : 'element is not editable' }
        }
        const value = action === 'clear' ? '' : String(payload.value ?? '')
        scrollNodeIntoViewIfNeeded(first)
        first.focus()
        if ('value' in first) {
          ;(first as HTMLInputElement).value = value
          first.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: value ? 'insertText' : 'deleteContentBackward', data: value }))
          first.dispatchEvent(new Event('change', { bubbles: true }))
          return performLocatorPrep(descriptor)
        }
        const selection = window.getSelection()
        if (selection) {
          const range = document.createRange()
          range.selectNodeContents(first)
          selection.removeAllRanges()
          selection.addRange(range)
        }
        first.dispatchEvent(new InputEvent('beforeinput', {
          bubbles: true,
          cancelable: true,
          inputType: value ? 'insertText' : 'deleteContentBackward',
          data: value,
        }))
        first.textContent = value
        first.dispatchEvent(new InputEvent('input', {
          bubbles: true,
          inputType: value ? 'insertText' : 'deleteContentBackward',
          data: value,
        }))
        first.dispatchEvent(new Event('change', { bubbles: true }))
        return performLocatorPrep(descriptor)
      }
      case 'selectOption': {
        // Programmatic dispatch (value + input/change), so a native <select>
        // hidden behind a custom dropdown is still settable: no visibility gate,
        // only enabled/disabled checks. Non-select targets get a precise error
        // instead of the generic "element not found".
        if (!first) return describeNoMatch(descriptor)
        const tagLine = elementStartTagFor(first).slice(0, 160)
        if (first.tagName.toLowerCase() !== 'select') {
          return {
            ok: false,
            error: `selectOption target is ${tagLine}, not a <select>; use tab.radiuswright.setCombobox(locator, text, { choose }) or click the option`,
            matchCount: nodes.length,
            elementHtml: tagLine,
            nodeId: nodeIdFor(first),
          }
        }
        const select = first as HTMLSelectElement
        const describe = { matchCount: nodes.length, elementHtml: tagLine, nodeId: nodeIdFor(select) }
        if (isDisabled(select)) return { ok: false, error: 'element is not enabled', ...describe }
        const choices = normalizeSelectOptionChoices(payload.value)
        if (!choices.length) return { ok: false, error: 'selectOption needs a value string, { value }, { label }, or { index }', ...describe }
        if (choices.length > 1 && !select.multiple) return { ok: false, error: `select is single-choice; pass one option, not ${choices.length}`, ...describe }
        const options = Array.from(select.options)
        const optionLabel = (option: HTMLOptionElement) => clean(option.label || option.textContent || '', 80)
        const availableOptions = options.slice(0, 10).map((option) => `${optionLabel(option)} (value=${option.value})`).join(', ')
          + (options.length > 10 ? `, … ${options.length - 10} more` : '')
        const chosen: HTMLOptionElement[] = []
        for (const choice of choices) {
          const match = matchSelectOption(options, choice)
          if (!match) {
            return { ok: false, error: `no option matches ${describeSelectOptionChoice(choice)}; options: ${availableOptions || 'none'}`, ...describe }
          }
          const group = match.parentElement
          if (match.disabled || (group && group.tagName.toLowerCase() === 'optgroup' && (group as HTMLOptGroupElement).disabled)) {
            return { ok: false, error: 'option is disabled', ...describe }
          }
          chosen.push(match)
        }
        if (select.multiple) {
          for (const option of options) option.selected = chosen.includes(option)
        } else {
          select.value = chosen[0].value
        }
        select.dispatchEvent(new Event('input', { bubbles: true }))
        select.dispatchEvent(new Event('change', { bubbles: true }))
        // Postcondition read from the control itself, not a visibility probe.
        const selected = Array.from(select.selectedOptions).map((option) => option.value)
        const wanted = chosen.map((option) => option.value)
        if (wanted.some((value) => !selected.includes(value))) {
          return { ok: false, error: `option ${wanted.join(', ')} did not stay selected (now ${selected.join(', ') || 'none'})`, ...describe, selected }
        }
        return { ok: true, ...describe, selected, selectedLabels: Array.from(select.selectedOptions).map(optionLabel) }
      }
      case 'overlayRecovery': {
        // In-page half of the obstructed-click recovery driven by the page
        // session: synthetic click on a dismiss control (fallback when the real
        // pointer path to it is itself blocked), close control inside a
        // same-origin overlay iframe, or hide the iframe outright.
        const cssPath = String(payload.cssPath || '')
        const kind = String(payload.kind || '')
        let overlay: Element | null = null
        try {
          overlay = cssPath ? document.querySelector(cssPath) : null
        } catch {
          overlay = null
        }
        if (!overlay) return { ok: false, error: 'overlay element not found' }
        if (kind === 'dismiss') {
          const control = (closestHitOwner(overlay) || overlay) as HTMLElement
          if (typeof control.click !== 'function') return { ok: false, error: 'dismiss control is not clickable' }
          control.click()
          return { ok: true, clicked: elementStartTagFor(control).slice(0, 160) }
        }
        if (kind === 'frame-dismiss') {
          let frameDocument: Document | null = null
          try {
            frameDocument = (overlay as HTMLIFrameElement).contentDocument || null
          } catch {
            frameDocument = null
          }
          if (!frameDocument || !frameDocument.body) return { ok: false, error: 'frame document is not accessible (cross-origin)' }
          const control = dismissControlWithin(frameDocument.body) as HTMLElement | null
          if (!control || typeof control.click !== 'function') return { ok: false, error: 'no close control inside the frame' }
          control.click()
          return { ok: true, clicked: elementStartTagFor(control).slice(0, 160) }
        }
        if (kind === 'hide-frame') {
          const frame = overlay as HTMLElement
          frame.style.setProperty('display', 'none', 'important')
          frame.setAttribute('data-radius-hidden-overlay', 'true')
          return { ok: true, hidden: elementStartTagFor(frame).slice(0, 160) }
        }
        return { ok: false, error: `unknown overlay recovery kind ${kind}` }
      }
      case 'evaluate': {
        if (!first) return null
        const source = String(payload.source || '')
        const args = Array.isArray(payload.args) ? payload.args : []
        const fn = (0, eval)(`(${source})`) as (node: Element, ...callArgs: unknown[]) => unknown
        return fn(first, ...args)
      }
      case 'evaluateAll': {
        const source = String(payload.source || '')
        const args = Array.isArray(payload.args) ? payload.args : []
        const fn = (0, eval)(`(${source})`) as (elements: Element[], ...callArgs: unknown[]) => unknown
        return fn(nodes as Element[], ...args)
      }
      case 'isChecked': {
        if (!first) return null
        const ariaChecked = first.getAttribute('aria-checked')
        if (ariaChecked !== null) return ariaChecked === 'true'
        return Boolean((first as HTMLInputElement).checked)
      }
      default:
        throw new Error(`Unsupported locator action: ${action}`)
    }
  }
  const resolveDomNodeRect = (nodeId: string) => {
    if (!nodeId.startsWith('css:')) return null
    const selector = nodeId.slice(4)
    const node = document.querySelector(selector)
    if (!node || !(node instanceof Element) || !isVisible(node)) return null
    return boxFor(node)
  }
  const scrollDomNode = (nodeId: string, deltaX: number, deltaY: number) => {
    if (!nodeId.startsWith('css:')) return false
    const selector = nodeId.slice(4)
    const node = document.querySelector(selector)
    if (!node || !(node instanceof Element)) return false
    let target: Element | null = node
    while (target) {
      const htmlTarget = target as HTMLElement
      if (typeof htmlTarget.scrollBy === 'function') {
        const canScrollY = htmlTarget.scrollHeight > htmlTarget.clientHeight
        const canScrollX = htmlTarget.scrollWidth > htmlTarget.clientWidth
        if (canScrollY || canScrollX || target === document.documentElement || target === document.body) {
          htmlTarget.scrollBy({ left: deltaX, top: deltaY, behavior: 'auto' })
          return true
        }
      }
      target = target.parentElement
    }
    window.scrollBy({ left: deltaX, top: deltaY, behavior: 'auto' })
    return true
  }
  const valueSummaryFor = (node: Element) => {
    const tag = node.tagName.toLowerCase()
    const type = clean(node.getAttribute('type')).toLowerCase()
    const maybeSensitive = [
      node.id,
      node.getAttribute('name'),
      node.getAttribute('autocomplete'),
      node.getAttribute('aria-label'),
      node.getAttribute('placeholder'),
    ].some((value) => sensitivePattern.test(String(value || '')))
    const sensitive = type === 'password' || type === 'hidden' || maybeSensitive
    if (tag === 'select') {
      const select = node as HTMLSelectElement
      const selected = Array.from(select.selectedOptions || [])
        .map((option) => clean(option.textContent || option.label || '', 120))
        .filter(Boolean)
      return { selectedText: selected.slice(0, 5), selectedCount: selected.length }
    }
    if (tag === 'input' || tag === 'textarea') {
      const value = String((node as HTMLInputElement | HTMLTextAreaElement).value || '')
      if (sensitive) return value ? { redacted: true, charCount: value.length } : { empty: true }
      return { empty: value.length === 0, charCount: value.length }
    }
    if ((node as HTMLElement).isContentEditable) {
      const value = clean((node as HTMLElement).innerText || node.textContent || '', 400)
      return { empty: value.length === 0, charCount: value.length }
    }
    return undefined
  }
  const optionSummaryFor = (node: Element) => {
    const tag = node.tagName.toLowerCase()
    const options: Array<Record<string, unknown>> = []
    if (tag === 'select') {
      const select = node as HTMLSelectElement
      for (const option of Array.from(select.options || []).slice(0, 40)) {
        options.push({
          text: clean(option.textContent || option.label || '', 120),
          selected: Boolean(option.selected),
          disabled: Boolean(option.disabled),
        })
      }
      return options
    }
    const scopes: Element[] = [node]
    const controlledId = node.getAttribute('aria-controls')
    if (controlledId) {
      const controlled = document.getElementById(controlledId)
      if (controlled) scopes.push(controlled)
    }
    if (['listbox', 'menu'].includes(roleFor(node))) scopes.push(node)
    const seen = new Set<Element>()
    for (const scope of scopes) {
      for (const option of Array.from(scope.querySelectorAll('[role="option"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], option')).slice(0, 60)) {
        if (!(option instanceof Element) || seen.has(option) || !visibleRect(option)) continue
        seen.add(option)
        options.push({
          node_id: nodeIdFor(option),
          role: roleFor(option),
          text: clean((option as HTMLElement).innerText || option.textContent || accessibleNameFor(option), 120),
          selected: option.getAttribute('aria-selected') === 'true' || (option as HTMLOptionElement).selected === true,
          disabled: option.getAttribute('aria-disabled') === 'true' || (option as HTMLOptionElement).disabled === true,
        })
        if (options.length >= 30) break
      }
      if (options.length >= 30) break
    }
    return options
  }
  const controlFromNode = (node: Element, rect: { x: number; y: number; width: number; height: number }) => {
    const tag = node.tagName.toLowerCase()
    const role = roleFor(node)
    const ariaExpanded = node.getAttribute('aria-expanded')
    const ariaSelected = node.getAttribute('aria-selected')
    const ariaChecked = node.getAttribute('aria-checked')
    const ariaPressed = node.getAttribute('aria-pressed')
    const disabled = (node as HTMLInputElement).disabled === true ||
      node.getAttribute('disabled') !== null ||
      node.getAttribute('aria-disabled') === 'true'
    const options = optionSummaryFor(node)
    return {
      node_id: nodeIdFor(node),
      ref: axRefFor(node),
      role,
      tag,
      type: clean(node.getAttribute('type') || tag),
      name: accessibleNameFor(node),
      text: clean((node as HTMLElement).innerText || node.textContent || '', 240),
      label: labelTextFor(node),
      href: tag === 'a' ? (node as HTMLAnchorElement).href || '' : undefined,
      rect,
      disabled,
      expanded: ariaExpanded === null ? null : ariaExpanded === 'true',
      selected: ariaSelected === null ? null : ariaSelected === 'true',
      checked: ariaChecked === null ? ((node as HTMLInputElement).checked === undefined ? null : Boolean((node as HTMLInputElement).checked)) : ariaChecked === 'true',
      pressed: ariaPressed === null ? null : ariaPressed === 'true',
      required: (node as HTMLInputElement).required === true || node.getAttribute('aria-required') === 'true',
      controls: clean(node.getAttribute('aria-controls') || ''),
      haspopup: clean(node.getAttribute('aria-haspopup') || ''),
      valueSummary: valueSummaryFor(node),
      options: options.length ? options : undefined,
    }
  }
  const collectVisible = <T>(selector: string, limit: number, mapNode: (node: Element, rect: { x: number; y: number; width: number; height: number }) => T) => {
    const values: T[] = []
    for (const node of queryAllDeep(document, selector)) {
      const rect = visibleRect(node)
      if (!rect) continue
      values.push(mapNode(node, rect))
      if (values.length >= limit) break
    }
    return values
  }
  // === Accessibility tree snapshot with short element refs =================
  // The model-facing observation: an indented role tree in Playwright
  // aria-snapshot style ("- link \"Docs\" [ref=e4]:" / "  - /url: ..."), built
  // from the same role/name computation the locator engine uses. Interactive and
  // landmark elements carry a short `[ref=eN]` handle that `tab.ax.*` actions and
  // `{ kind: 'ref' }` locators resolve back to the live element, so the model
  // never copies CSS paths. Refs are stable for the document's lifetime (WeakMap
  // keyed by element) and survive re-snapshots.
  const axRefByNode = new WeakMap<Element, string>()
  const documentTokens = new WeakMap<Document, string>()
  const documentTokenFor = (doc: Document): string => {
    let token = documentTokens.get(doc)
    if (!token) { token = `${Date.now()}-${Math.random()}`; documentTokens.set(doc, token) }
    return token
  }
  const axNodeByRef = new Map<string, WeakRef<Element>>()
  let axRefCounter = 0
  const axRefFor = (node: Element): string => {
    const existing = axRefByNode.get(node)
    if (existing) return existing
    axRefCounter += 1
    const ref = `e${axRefCounter}`
    axRefByNode.set(node, ref)
    axNodeByRef.set(ref, new WeakRef(node))
    return ref
  }
  // True when the node already carries a ref (was emitted in a tree); never mints one.
  const axHasRef = (node: Element): boolean => axRefByNode.has(node)
  const normalizeAxRef = (ref: unknown): string => {
    if (typeof ref === 'number' && Number.isFinite(ref)) return `e${Math.trunc(ref)}`
    if (ref && typeof ref === 'object' && typeof (ref as { ref?: unknown }).ref === 'string') return normalizeAxRef((ref as { ref: string }).ref)
    return clean(ref, 32).replace(/^\[?ref=/, '').replace(/\]$/, '')
  }
  const axNodeForRef = (ref: unknown): Element | null => {
    const weak = axNodeByRef.get(normalizeAxRef(ref))
    const node = weak ? weak.deref() : undefined
    return node && node.isConnected ? node : null
  }
  // What a ref pointed at when the tree was rendered. Frameworks re-render
  // lists and forms between the agent's snapshot and its next action (4-14 s
  // apart in fleet runs), replacing the node the WeakRef held; the page and
  // URL are unchanged and an equivalent element is right there. Re-anchoring
  // by this fingerprint lets `tab.ax.click('e12')` land instead of failing as
  // "ref not in the current accessibility tree".
  const axIdentityAttributes = ['id', 'href', 'name', 'type', 'formaction', 'data-testid'] as const
  const axIdentityFor = (node: Element): Array<string | null> => axIdentityAttributes.map((key) => node.getAttribute(key))
  type AxRefMeta = { role: string; name: string; cssPath: string; tag: string; doc: string; identity: Array<string | null> }
  const axRefMeta = new Map<string, AxRefMeta>()
  type AxRefReanchor = { ref: string; by: 'css-path' | 'role-name'; role: string; name: string; cssPath: string }
  const rebindAxRef = (ref: string, node: Element): void => {
    const previous = axRefByNode.get(node)
    if (previous && previous !== ref) axNodeByRef.set(previous, new WeakRef(node))
    axRefByNode.set(node, ref)
    axNodeByRef.set(ref, new WeakRef(node))
  }
  let axRecoveryProbe: { attempts: number; succeeded: number } | undefined
  const reanchorAxRef = (rawRef: unknown): { node: Element; info: AxRefReanchor } | null => {
    if (axRecoveryProbe) axRecoveryProbe.attempts += 1
    const ref = normalizeAxRef(rawRef)
    const meta = axRefMeta.get(ref)
    if (!meta || meta.doc !== documentTokenFor(document)) return null
    // Position, role/name, control type and test selectors can all be shared
    // by different list items. Without an explicit element/destination key,
    // even one remaining "Delete" button is not proof of the old target.
    if (![0, 1, 4].some((index) => Boolean(meta.identity[index]?.trim()))) return null
    const sameShape = (node: Element): boolean => {
      if (node.tagName.toLowerCase() !== meta.tag) return false
      if (axIdentityFor(node).some((value, index) => value !== meta.identity[index])) return false
      if (roleFor(node) !== meta.role) return false
      if (!meta.name) return true
      return clean(accessibleNameFor(node), 200) === meta.name
    }
    let candidate: Element | null = null
    let by: AxRefReanchor['by'] = 'css-path'
    if (meta.cssPath) {
      try {
        const byPath = document.querySelector(meta.cssPath)
        // The path must still describe this node exactly: a structure change
        // that adds siblings turns `ul > a` into `ul > a:nth-of-type(1)`, and
        // that first match is a guess, not the element the ref meant.
        if (byPath && byPath.isConnected && sameShape(byPath) && isVisible(byPath) && cssPathFor(byPath) === meta.cssPath
          && allElementsDeep(document).filter((node) => isVisible(node) && sameShape(node)).length === 1) candidate = byPath
      } catch {
        candidate = null
      }
    }
    if (!candidate && meta.name) {
      // Unique visible element with the same role and name; two matches means
      // the ref is genuinely ambiguous now and must not be guessed.
      const matches = allElementsDeep(document).filter((node) => isVisible(node)
        && roleFor(node) === meta.role && clean(accessibleNameFor(node), 200) === meta.name)
      if (matches.length === 1 && sameShape(matches[0])) {
        candidate = matches[0]
        by = 'role-name'
      }
    }
    if (!candidate) return null
    if (axRecoveryProbe) axRecoveryProbe.succeeded += 1
    rebindAxRef(ref, candidate)
    const info: AxRefReanchor = { ref, by, role: meta.role, name: meta.name, cssPath: cssPathFor(candidate) }
    axRefMeta.set(ref, { ...meta, cssPath: info.cssPath })
    // Remembered until the next action on this ref reports it: the settle
    // loop's first probe re-anchors and rebinds, and the probe that finally
    // succeeds would otherwise find the ref bound already and say nothing.
    axRefRecentReanchor.set(ref, info)
    return { node: candidate, info }
  }
  const axRefRecentReanchor = new Map<string, AxRefReanchor>()
  const takeRecentReanchor = (descriptor: LocatorDescriptor): AxRefReanchor | undefined => {
    let current: LocatorDescriptor | undefined = descriptor
    while (current) {
      if (current.kind === 'ref') {
        const ref = normalizeAxRef(current.value)
        const info = axRefRecentReanchor.get(ref)
        if (info) axRefRecentReanchor.delete(ref)
        return info
      }
      current = current.base
    }
    return undefined
  }
  // Set by `resolve` when a ref was re-anchored, read once by the action that
  // triggered the resolve so the trace can say the element was re-found.
  let lastAxRefReanchor: AxRefReanchor | null = null
  const AX_INTERACTIVE_ROLES = new Set([
    'button', 'link', 'textbox', 'searchbox', 'combobox', 'listbox', 'option', 'checkbox', 'radio',
    'switch', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'slider', 'spinbutton',
    'treeitem', 'scrollbar',
  ])
  const AX_CONTAINER_REF_ROLES = new Set([
    'dialog', 'alertdialog', 'navigation', 'main', 'banner', 'contentinfo', 'complementary', 'region',
    'form', 'search', 'table', 'grid', 'list', 'tablist', 'tabpanel', 'menu', 'tree', 'article',
    'row', 'rowgroup', 'listitem',
  ])
  const AX_SKIP_TAGS = new Set(['script', 'style', 'noscript', 'template', 'head', 'meta', 'link', 'title'])
  // Roles whose name normally comes from content: when it is empty the control
  // is icon-only and undescribable by role+name, so the tree says so. Form
  // fields keep their plain line (an unlabeled input is common and its value /
  // placeholder already show).
  const AX_UNNAMED_MARKER_ROLES = new Set(['button', 'link', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'treeitem'])
  // Roles worth naming in a truncation notice (what a model acts on).
  const AX_TRUNCATION_SUMMARY_ROLES = new Set(['button', 'link', 'textbox', 'searchbox', 'combobox', 'checkbox', 'radio', 'menuitem', 'option', 'tab', 'slider', 'spinbutton', 'switch', 'listbox', 'dialog', 'clickable'])
  const AX_CONTENT_NAME_CONTAINERS = new Set([
    'row', 'cell', 'gridcell', 'columnheader', 'rowheader', 'rowgroup', 'table', 'grid', 'treegrid',
    'list', 'listitem', 'group', 'region', 'article', 'tabpanel', 'menu', 'menubar', 'toolbar',
    'tree', 'directory', 'feed', 'figure', 'term', 'definition',
  ])
  const isAxInteractive = (node: Element, role: string): boolean => {
    if (AX_INTERACTIVE_ROLES.has(role)) return true
    try {
      if (node.matches(INTERACTIVE_SELECTOR)) return true
    } catch {
      // Invalid selector contexts (e.g. SVG-only documents) fall through.
    }
    if ((node as HTMLElement).isContentEditable) return true
    const tabindex = node.getAttribute('tabindex')
    return tabindex !== null && Number(tabindex) >= 0
  }
  // Interactive owners whose descendants must NOT become `clickable` lines: the
  // owner is the handle. Container widgets (slider, listbox, menu, tablist) are
  // deliberately absent — their tick labels / items are the clickable parts.
  const CLICK_OWNER_SELECTOR = 'a[href], button, input, select, textarea, summary, label, [contenteditable="true"], [role="button"], [role="link"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="option"], [role="tab"], [role="checkbox"], [role="radio"], [role="switch"], [role="treeitem"]'
  const isClickableTextLeaf = (node: Element, style: CSSStyleDeclaration | null): boolean => {
    if (!style || style.cursor !== 'pointer') return false
    if (node.children.length > 0) return false
    const text = clean(node.textContent || '', 80)
    // Needs a word: bullets, separators and bare digits ("•", "·", ",", "2")
    // inside clickable cards were 1/3 of the marked lines in fleet-250 and
    // none was ever a target.
    if (!text || text.length > 40 || !/[\p{L}\p{N}]{2,}|[\p{L}]/u.test(text)) return false
    const parent = parentOrShadowHost(node)
    if (!parent) return false
    if (closestAcrossShadow(parent, CLICK_OWNER_SELECTOR)) return false
    // `cursor` inherits: every leaf inside a clickable card reports pointer.
    // Only the node where the pointer cursor originates is a control of its
    // own (slider ticks, chips); inherited pointers are the card's, and the
    // card is not a leaf. fleet-250-1006-locators-r1: 9,196 marked lines, the
    // top names were card fields ("Bedrooms", "Carbs", "Specialty:").
    const parentStyle = computedStyleOf(parent)
    if (parentStyle && parentStyle.cursor === 'pointer') return false
    return true
  }
  // Best non-accessible hint for an interactive node with no accessible name
  // (icon-only buttons): title, submit type, test ids, aria-controls, id.
  const unnamedHintFor = (node: Element): string => {
    const hints: string[] = []
    const title = clean(node.getAttribute('title') || '', 40)
    if (title) hints.push(`title=${JSON.stringify(title)}`)
    const type = clean(node.getAttribute('type') || '', 20).toLowerCase()
    if (type && type !== 'button' && type !== 'text') hints.push(`type=${type}`)
    for (const attr of ['data-testid', 'data-test', 'data-selenium', 'data-qa', 'data-cy']) {
      const value = clean(node.getAttribute(attr) || '', 40)
      if (value) { hints.push(`${attr}=${JSON.stringify(value)}`); break }
    }
    const controls = clean(node.getAttribute('aria-controls') || '', 40)
    if (controls) hints.push(`controls=#${controls}`)
    const id = clean(node.getAttribute('id') || '', 40)
    if (id && hints.length < 2) hints.push(`id=#${id}`)
    const svgTitle = node.querySelector('svg title, svg desc')
    const icon = svgTitle ? clean(svgTitle.textContent || '', 40) : ''
    if (icon) hints.push(`icon=${JSON.stringify(icon)}`)
    else if (node.querySelector('svg, img')) hints.push('icon-only')
    return hints.length ? `; ${hints.slice(0, 3).join(' ')}` : ''
  }
  const axStateAttrs = (node: Element, role: string): string[] => {
    const attrs: string[] = []
    if (role === 'heading') {
      const level = levelFor(node)
      if (level) attrs.push(`level=${level}`)
    }
    const checked = checkedState(node)
    if (checked === true) attrs.push('checked')
    else if (checked === 'mixed') attrs.push('checked=mixed')
    if (isDisabled(node)) attrs.push('disabled')
    if (expandedState(node) === true) attrs.push('expanded')
    if (pressedState(node) === true) attrs.push('pressed')
    if (selectedState(node) === true) attrs.push('selected')
    if ((node as HTMLInputElement).required === true || node.getAttribute('aria-required') === 'true') attrs.push('required')
    if (isReadonly(node) === true) attrs.push('readonly')
    const inputType = node.tagName.toLowerCase() === 'input' ? clean(node.getAttribute('type') || 'text').toLowerCase() : ''
    const valueless = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'file', 'hidden'])
    const summary = valueless.has(inputType) ? undefined : valueSummaryFor(node) as Record<string, unknown> | undefined
    if (summary) {
      if (Array.isArray(summary.selectedText) && summary.selectedText.length) {
        attrs.push(`value="${String(summary.selectedText.join(', ')).replace(/"/g, '\\"').slice(0, 120)}"`)
      } else if (summary.redacted === true) {
        attrs.push('value=redacted')
      } else if (summary.empty === true) {
        attrs.push('empty')
      } else if (typeof summary.charCount === 'number' && summary.charCount > 0) {
        attrs.push(`value=${summary.charCount} chars`)
      }
    }
    return attrs
  }
  const axChildNodes = (node: Element): Node[] => {
    if (node.tagName.toLowerCase() === 'slot' && typeof (node as HTMLSlotElement).assignedNodes === 'function') {
      const assigned = (node as HTMLSlotElement).assignedNodes({ flatten: true })
      if (assigned.length) return assigned
    }
    const shadowRoot = (node as Element & { shadowRoot?: ShadowRoot | null }).shadowRoot
    if (shadowRoot) return Array.from(shadowRoot.childNodes)
    return Array.from(node.childNodes)
  }
  // Last full tree per document (the helper lives for one document), keyed by
  // root ref so a scoped snapshot never diffs against a whole-page one. Lets
  // `mode: 'auto'` return only what changed since the previous snapshot — the
  // same first-full-then-diff behaviour the Codex Chrome plugin uses instead of
  // re-sending the whole tree after every action.
  const axLastLines = new Map<string, string[]>()
  const axIndentOf = (line: string) => line.length - line.replace(/^ */, '').length
  const axAncestorsOf = (lines: string[], index: number): string[] => {
    const out: string[] = []
    let indent = axIndentOf(lines[index])
    for (let i = index - 1; i >= 0 && indent > 0; i -= 1) {
      const current = axIndentOf(lines[i])
      if (current < indent) {
        out.unshift(lines[i])
        indent = current
      }
    }
    return out
  }
  // The diff itself lives in ax-tree-diff.ts (pure, unit-tested, injected by source).
  // `updateBaseline: false` renders the tree without making it the reference
  // for the next diff: observations taken on behalf of someone other than the
  // agent (eval evidence captures) must not move the agent's baseline.
  // Wall-clock budget for one tree walk. On a starved renderer a full walk of
  // a heavy page (style resolution + layout per node) can outlive the whole
  // browser_run cell and the model gets nothing; stopping at the budget and
  // returning the partial tree keeps the read useful.
  const AX_DEFAULT_BUDGET_MS = 2_000
  const axNow = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now())
  const axSnapshot = (options: { maxChars?: number; root?: unknown; mode?: 'full' | 'diff' | 'auto'; updateBaseline?: boolean; budgetMs?: number; frameSelectors?: string[]; outerFrameSelectors?: string[] } = {}) => {
    const maxChars = Math.max(500, Math.min(Number(options.maxChars) || 16_000, 60_000))
    const budgetMs = Math.max(50, Math.min(Number(options.budgetMs) || AX_DEFAULT_BUDGET_MS, 10_000))
    const mode = options.mode === 'diff' || options.mode === 'auto' ? options.mode : 'full'
    const outerFrameSelectors = Array.isArray(options.outerFrameSelectors) ? options.outerFrameSelectors.filter((s): s is string => typeof s === 'string' && s.trim().length > 0) : []
    const frameSelectors = Array.isArray(options.frameSelectors) ? options.frameSelectors.filter((s): s is string => typeof s === 'string' && s.trim().length > 0) : []
    const baseFrameChain = [...outerFrameSelectors, ...frameSelectors]
    const resolveFullUrl = (rawAttr: string, ownerDoc: Document | null | undefined): string => {
      const trimmed = String(rawAttr || '').trim()
      if (!trimmed) return ''
      try {
        const base = ownerDoc?.baseURI || targetDoc.baseURI || (typeof location !== 'undefined' ? location.href : '')
        return base ? new URL(trimmed, base).href : trimmed
      } catch {
        return trimmed
      }
    }
    const formatFrameChainCall = (chain: string[]): string => (
      `tab.playwright${chain.map((sel) => `.frameLocator(${JSON.stringify(sel)})`).join('')}.ax.get()`
    )
    let targetDoc: Document = document
    if (frameSelectors.length > 0) {
      let scope: ParentNode = document
      for (const frameSel of frameSelectors) {
        const frameEl = queryAllDeep(scope, frameSel).find((el) => tagNameOf(el) === 'IFRAME' || tagNameOf(el) === 'FRAME') as HTMLIFrameElement | undefined
        if (!frameEl) {
          return { text: `- [frame not found for selector ${JSON.stringify(frameSel)}]`, truncated: false, nodeCount: 0, refCount: 0, lineCount: 1, maxChars, mode: 'full' as const, changed: null, budgetExceeded: false, elapsedMs: 0, empty: true }
        }
        let childDoc: Document | null = null
        try { childDoc = frameEl.contentDocument } catch { childDoc = null }
        if (!childDoc) {
          return { text: `- [frame ${JSON.stringify(frameSel)} is cross-origin or not yet loaded]`, truncated: false, nodeCount: 0, refCount: 0, lineCount: 1, maxChars, mode: 'full' as const, changed: null, budgetExceeded: false, elapsedMs: 0, empty: true }
        }
        targetDoc = childDoc
        scope = childDoc
      }
    }
    const rootNode = options.root !== undefined && options.root !== null && options.root !== '' ? axNodeForRef(options.root) : null
    if (options.root && !rootNode) {
      return { text: `- [ref ${normalizeAxRef(options.root)} is stale or removed; call tab.ax.get() for a fresh tree]`, truncated: false, nodeCount: 0, refCount: 0, lineCount: 1, maxChars, mode: 'full' as const, changed: null, budgetExceeded: false, elapsedMs: 0 }
    }
    const frameKey = frameSelectors.length ? `frame:${frameSelectors.join('>>')}:` : ''
    const diffKey = `${frameKey}${rootNode ? axRefFor(rootNode) : '*'}`
    const start: Element | null = rootNode || targetDoc.body || targetDoc.documentElement
    const lines: string[] = []
    const refs = new Set<string>()
    let nodeCount = 0
    let hardCap = false
    let budgetExceeded = false
    const walkStartedAt = axNow()
    const MAX_NODES = 5_000
    const quote = (value: string, limit = 120) => `"${clean(value, limit).replace(/"/g, '\\"')}"`
    const emitLine = (depth: number, line: string) => {
      lines.push(`${'  '.repeat(depth)}${line}`)
      return lines.length - 1
    }
    // Whether an element that draws nothing itself (display:contents, or
    // visibility:hidden) still draws something through its descendants.
    // Answered once per element per snapshot and under a shared cap, so nested
    // or very large wrappers cannot run past the walk's own budget; past the cap
    // a wrapper simply gets no line of its own (its children are still walked).
    const contentsRenderCache = new WeakMap<Element, boolean>()
    let contentsChecks = 0
    const CONTENTS_CHECK_LIMIT = 4000
    const contentsRenders = (element: Element): boolean => {
      const cached = contentsRenderCache.get(element)
      if (cached !== undefined) return cached
      const ownStyle = computedStyleOf(element)
      // Direct text is drawn only when the element itself is visible.
      const ownTextShows = !ownStyle || ownStyle.visibility === 'visible'
      let rendered = false
      for (let child = element.firstChild; child && !rendered; child = child.nextSibling) {
        contentsChecks += 1
        if (contentsChecks > CONTENTS_CHECK_LIMIT) break
        if (child.nodeType === 3) {
          rendered = ownTextShows && Boolean((child.textContent || '').trim()) && textNodeHasBox(child)
          continue
        }
        if (child.nodeType !== 1) continue
        const childElement = child as Element
        const childStyle = computedStyleOf(childElement)
        if (!childStyle) continue
        if (childStyle.display === 'contents') {
          // Look through it whatever its own visibility: a deeper descendant
          // can turn visibility back on.
          rendered = contentsRenders(childElement)
        } else if (passesStyleVisibility(childElement, childStyle)) {
          const rect = childElement.getBoundingClientRect()
          rendered = rect.width > 0 && rect.height > 0
        } else if (childStyle.visibility !== 'visible') {
          const checkVisibility = (childElement as Element & { checkVisibility?: () => boolean }).checkVisibility
          // Hidden but laid out: its descendants may restore visibility.
          if (typeof checkVisibility !== 'function' || checkVisibility.call(childElement)) rendered = contentsRenders(childElement)
        }
      }
      contentsRenderCache.set(element, rendered)
      return rendered
    }
    const visit = (
      node: Element,
      depth: number,
      run: { parts: string[]; depth: number } | null = null,
      flushParent: () => void = () => undefined,
      frameChain: string[] = baseFrameChain,
    ): void => {
      if (hardCap) return
      const tag = node.tagName.toLowerCase()
      if (AX_SKIP_TAGS.has(tag)) return
      if (node.getAttribute('aria-hidden') === 'true') return
      const style = computedStyleOf(node)
      // Two cases where the element itself draws nothing but its subtree does, so
      // the walk must go on into the children instead of dropping them:
      // - display:contents: the element has no box (checkVisibility() is false)
      //   while its children render in its place. Framer and other frameworks
      //   wrap whole pages in such elements; student.com's city page read back
      //   as an empty tree in every run of 2026-11-11..15.
      // - visibility:hidden: a descendant can set visibility:visible again.
      const contentsOnly = Boolean(style && style.display === 'contents')
      // A display:contents element still has a visibility of its own: when it is
      // hidden, its role and direct text stay out (hidden text keeps its layout
      // box), and only descendants that turn visibility back on are kept.
      let selfHidden = Boolean(style && contentsOnly && style.visibility !== 'visible')
      if (style && !contentsOnly) {
        if (!passesStyleVisibility(node, style)) {
          if (style.visibility === 'visible') return
          const checkVisibility = (node as Element & { checkVisibility?: () => boolean }).checkVisibility
          if (typeof checkVisibility === 'function' && !checkVisibility.call(node)) return
          selfHidden = true
        }
      }
      nodeCount += 1
      if (nodeCount > MAX_NODES) {
        hardCap = true
        return
      }
      // Check the clock every 32 nodes: cheap enough to run on every walk,
      // frequent enough that an overrun stays within a few nodes of the budget.
      if ((nodeCount & 31) === 0 && axNow() - walkStartedAt > budgetMs) {
        hardCap = true
        budgetExceeded = true
        return
      }
      const box = node.getBoundingClientRect()
      // A display:contents element is laid out through its children: it counts as
      // rendered when one of them is.
      const hasBox = !selfHidden && (contentsOnly ? contentsRenders(node) : box.width > 0 && box.height > 0)
      const isPdfEmbed = hasBox && (
        (tag === 'embed' && ((node.getAttribute('type') || '').toLowerCase().includes('pdf') || /\.pdf(?:[?#]|$)/i.test(node.getAttribute('src') || ''))) ||
        (tag === 'object' && ((node.getAttribute('type') || '').toLowerCase().includes('pdf') || /\.pdf(?:[?#]|$)/i.test(node.getAttribute('data') || '')))
      )
      if (isPdfEmbed) {
        flushParent()
        const rawAttr = node.getAttribute('src') || node.getAttribute('data') || ''
        const resolvedPdfUrl = resolveFullUrl(rawAttr, node.ownerDocument)
        const displaySrc = clean(resolvedPdfUrl || rawAttr, 140)
        emitLine(depth, `- [pdf embed${displaySrc ? ` src="${displaySrc}"` : ''}: call tab.pdf.extractText(${resolvedPdfUrl ? JSON.stringify(resolvedPdfUrl) : ''}) or tab.screenshot() to inspect its contents]`)
        return
      }
      const role = roleFor(node)
      const wrapper = !role || role === 'generic' || role === 'none' || role === 'presentation'
      // Role-less leaf text with a pointer cursor and no interactive owner
      // (slider tick labels, filter chips, "50m"): the site made it clickable
      // but the tree had no handle for it, so models fell back to getByText and
      // strict-mode violations (WebMD). Give it a ref under the role `clickable`.
      const clickableText = hasBox && wrapper && isClickableTextLeaf(node, style)
      const interactive = hasBox && (isAxInteractive(node, role) || clickableText)
      const explicitName = node.hasAttribute('aria-label') || node.hasAttribute('aria-labelledby') || node.hasAttribute('title')
      // Containers that take their name from content (rows, cells, lists, regions)
      // would repeat their whole text as a name; show only explicit labels there.
      const contentNamedContainer = AX_CONTENT_NAME_CONTAINERS.has(role) && !explicitName
      const name = clickableText
        ? clean(renderedTextFor(node), 60)
        : (!contentNamedContainer && ((hasBox && (!wrapper || interactive)) || (wrapper && node.hasAttribute('aria-label'))) ? accessibleNameFor(node) : '')
      const emits = hasBox && (!wrapper || interactive || Boolean(name) || tag === 'iframe')
      let lineIndex = -1
      if (emits) {
        flushParent()
        const shownRole = tag === 'iframe' && wrapper ? 'iframe' : (clickableText ? 'clickable' : (wrapper ? 'generic' : role))
        const attrs = axStateAttrs(node, role)
        let ref = ''
        if (interactive || AX_CONTAINER_REF_ROLES.has(role) || tag === 'iframe') {
          ref = axRefFor(node)
          refs.add(ref)
          axRefMeta.set(ref, { role: shownRole, name: clean(name, 200), cssPath: cssPathFor(node), tag, doc: documentTokenFor(node.ownerDocument), identity: axIdentityFor(node) })
        }
        const parts = [`- ${shownRole}`]
        if (name) parts.push(quote(name))
        // An interactive node with no accessible name is undescribable by role +
        // name, so models indexed into getByRole('button').nth(i) (B&H). Say it is
        // unnamed and carry the best non-accessible hint so the ref gets used.
        else if (interactive && !clickableText && AX_UNNAMED_MARKER_ROLES.has(role)) parts.push(`[unnamed${unnamedHintFor(node)}]`)
        for (const attr of attrs) parts.push(`[${attr}]`)
        // A dialog that takes the page over often has no readable content (an
        // app promo drawn as one image). Say so on its line: the agent otherwise
        // reads the tree beneath it as the visible page.
        if (blocksPage(node, role)) parts.push('[blocks the page]')
        if (ref) parts.push(`[ref=${ref}]`)
        lineIndex = emitLine(depth, parts.join(' '))
        const childDepth = depth + 1
        if (tag === 'a' && (node as HTMLAnchorElement).href) {
          emitLine(childDepth, `- /url: ${clean((node as HTMLAnchorElement).href, 160)}`)
        }
        if (tag === 'iframe') {
          const selector = cssPathFor(node) || 'iframe'
          const nextChain = [...frameChain, selector]
          let frameBody: Element | null = null
          try {
            frameBody = (node as HTMLIFrameElement).contentDocument?.body || null
          } catch {
            frameBody = null
          }
          if (frameBody) visit(frameBody, childDepth, null, () => undefined, nextChain)
          else {
            const rawSrcAttr = node.getAttribute('src') || ''
            const resolvedSrc = resolveFullUrl(rawSrcAttr, node.ownerDocument)
            const displaySrc = clean(resolvedSrc || rawSrcAttr, 140)
            const frameName = clean(node.getAttribute('name') || node.getAttribute('title') || '', 80)
            const meta = [
              selector ? `selector="${selector}"` : '',
              frameName ? `name="${frameName}"` : '',
              displaySrc ? `src="${displaySrc}"` : '',
            ].filter(Boolean).join(' ')
            const pdfHint = resolvedSrc && /\.pdf(?:[?#]|$)/i.test(resolvedSrc)
              ? `; or tab.pdf.extractText(${JSON.stringify(resolvedSrc)})`
              : ''
            emitLine(childDepth, `- [cross-origin frame${meta ? ` ${meta}` : ''}: inspect with ${formatFrameChainCall(nextChain)}${pdfHint}]`)
          }
        }
      }
      const childDepth = emits ? depth + 1 : depth
      // Text inside a <label> that labels a control is already the control's name.
      const labelsControl = tag === 'label' && Boolean((node as HTMLLabelElement).control)
      const ownRun = emits ? { parts: [] as string[], depth: childDepth } : run
      const flush = (target: { parts: string[]; depth: number } | null) => {
        if (!target || !target.parts.length) return
        const text = clean(target.parts.join(' '), 300)
        target.parts.length = 0
        if (!text) return
        // Roles named from content already show this text in their name.
        if (emits && name && (allowsNameFromContent(role, false) || clickableText) && name.includes(text)) return
        emitLine(target.depth, `- text: ${text}`)
      }
      let emittedChildren = 0
      const MAX_CHILDREN = 60
      for (const child of axChildNodes(node)) {
        if (hardCap) break
        if (child.nodeType === 3) {
          const text = clean(child.textContent || '', 200)
          if (!text || !hasBox || labelsControl) continue
          // Text directly inside a display:contents element is drawn only if it
          // has a box of its own.
          if (contentsOnly && !textNodeHasBox(child)) continue
          // Roles that take their name from content already show the text.
          if (emits && name && (allowsNameFromContent(role, false) || clickableText) && name.includes(text)) continue
          if (ownRun) ownRun.parts.push(text)
          continue
        }
        if (child.nodeType !== 1) continue
        const before = lines.length
        const beforeRunLen = ownRun ? ownRun.parts.length : 0
        visit(child as Element, childDepth, ownRun, () => flush(ownRun), frameChain)
        if (lines.length > before) {
          emittedChildren += 1
          if (emittedChildren >= MAX_CHILDREN) {
            const remaining = axChildNodes(node).filter((n) => n.nodeType === 1).length - emittedChildren
            if (remaining > 0) {
              const scope = lineIndex >= 0 ? lines[lineIndex].match(/\[ref=(e\d+)\]/)?.[1] : undefined
              emitLine(childDepth, `- [${remaining} more children omitted${scope ? `; tab.ax.get({ root: "${scope}" })` : ''}]`)
            }
            break
          }
        } else if (ownRun && ownRun.parts.length === beforeRunLen) {
          // nothing rendered for this child
        }
      }
      if (emits) flush(ownRun)
      if (lineIndex >= 0) {
        const prefix = `${'  '.repeat(depth + 1)}- text: `
        if (lines.length === lineIndex + 2 && lines[lineIndex + 1].startsWith(prefix)) {
          // Single text child collapses onto the element line: "- paragraph: Hello".
          const text = lines[lineIndex + 1].slice(prefix.length)
          lines.length = lineIndex + 1
          lines[lineIndex] = `${lines[lineIndex]}: ${text}`
        } else if (lines.length > lineIndex + 1 && lines[lineIndex + 1].startsWith(`${'  '.repeat(depth + 1)}- `)) {
          lines[lineIndex] = `${lines[lineIndex]}:`
        }
      }
    }
    if (start) visit(start, 0)
    const elapsedMs = Math.round(axNow() - walkStartedAt)
    // Never hand back "" as a tree: an empty walk means the document is being
    // replaced, has not rendered, or every node is hidden. A blank observation
    // read as "nothing on the page" (Dillards add-to-bag) — say what it is.
    let empty = lines.length === 0
    if (empty) {
      const isPdfDoc = (() => {
        try {
          if (targetDoc.contentType === 'application/pdf') return true
          if (targetDoc.querySelector('embed[type="application/pdf"]')) return true
          return /\.pdf(?:[?#]|$)/i.test(targetDoc.location?.pathname || '')
        } catch { return false }
      })()
      if (isPdfDoc) {
        const pdfUrl = (() => { try { return clean(targetDoc.location?.href || '', 200) } catch { return '' } })()
        lines.push(`- [pdf document${pdfUrl ? `: ${pdfUrl}` : ''}; browser PDF viewer has no DOM text tree — call tab.pdf.extractText() or tab.screenshot() to inspect its contents]`)
        empty = false
      } else {
        const ready = (() => { try { return targetDoc.readyState } catch { return 'unknown' } })()
        const bodyNodes = (() => { try { return targetDoc.body ? targetDoc.body.getElementsByTagName('*').length : 0 } catch { return 0 } })()
        lines.push(`- [empty tree: ${bodyNodes === 0 ? 'the document has no rendered body yet' : `${bodyNodes} DOM nodes present but none is visible`} (readyState=${ready}); the page is being replaced or has not rendered. Do not act on this snapshot — wait for the page to settle (tab.playwright.waitForLoadState or a short sleep) and call tab.ax.get() again]`)
      }
    }
    const previous = axLastLines.get(diffKey)
    // A budget-cut walk is not a baseline: diffing against it would report the
    // unvisited remainder as "added" on the next read.
    // A temporary empty body is not a new baseline. Repeated reads while an
    // SPA replaces its document must keep reporting pending content, rather
    // than turning the second empty read into a misleading "no changes" diff.
    if (options.updateBaseline !== false && !budgetExceeded && !empty) axLastLines.set(diffKey, lines)
    if (mode !== 'full' && previous && !budgetExceeded && !empty) {
      const diff = diffAxTree(previous, lines)
      if (diff && diff.added === 0 && diff.removed === 0) {
        return { text: '- [no accessibility-tree changes since the previous snapshot; call tab.ax.get({ mode: "full" }) to re-read it]', truncated: false, nodeCount, refCount: refs.size, lineCount: lines.length, maxChars, mode: 'diff' as const, changed: 0 }
      }
      const fullChars = lines.reduce((sum, line) => sum + line.length + 1, 0)
      // A diff that is nearly the whole tree is worse than the tree itself.
      if (diff && diff.text.length < Math.min(maxChars, fullChars) * 0.6) {
        const header = `- [changes since the previous snapshot: +${diff.added} -${diff.removed} lines; unchanged ancestors shown for context; tab.ax.get({ mode: "full" }) re-reads the whole tree]`
        let body = diff.text
        let truncatedDiff = false
        if (header.length + 1 + body.length > maxChars) {
          body = body.slice(0, Math.max(0, maxChars - header.length - 80))
          body = body.slice(0, body.lastIndexOf('\n'))
          truncatedDiff = true
        }
        return {
          text: `${header}\n${body}${truncatedDiff ? '\n- [diff truncated; call tab.ax.get({ mode: "full", maxChars: ' + Math.min(60_000, maxChars * 2) + ' })]' : ''}`,
          truncated: truncatedDiff,
          nodeCount,
          refCount: refs.size,
          lineCount: lines.length,
          maxChars,
          mode: 'diff' as const,
          changed: diff.added + diff.removed,
        }
      }
    }
    let text = ''
    let kept = 0
    for (const line of lines) {
      if (text.length + line.length + 1 > maxChars) break
      text += (text ? '\n' : '') + line
      kept += 1
    }
    const omitted = lines.length - kept
    const truncated = omitted > 0 || hardCap
    if (truncated) {
      const rootHint = rootNode ? '' : ' or tab.ax.get({ root: "eN" }) to expand one region'
      if (budgetExceeded) {
        text += `${text ? '\n' : ''}- [partial tree: the walk stopped after ${elapsedMs}ms (time budget ${budgetMs}ms) at ${nodeCount} nodes; the page is slow to read right now. Act on what is shown, call tab.ax.get({ root: "eN" }) for one region, or tab.ax.get({ budgetMs: ${Math.min(10_000, budgetMs * 2)} }) to wait longer]`
      } else {
        // Say what was cut, by interactive role, and where it starts: a line
        // count alone hid a searchbox 134 lines down (IGN) and the model fell
        // back to guessing a label. Name the first omitted region's ref so one
        // scoped tab.ax.get({ root }) recovers it.
        const omittedLines = lines.slice(kept)
        const roleCounts = new Map<string, number>()
        for (const line of omittedLines) {
          const match = /^\s*- ([a-z]+)\b/.exec(line)
          const role = match ? match[1] : ''
          if (role && AX_TRUNCATION_SUMMARY_ROLES.has(role)) roleCounts.set(role, (roleCounts.get(role) ?? 0) + 1)
        }
        const summary = Array.from(roleCounts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 6)
          .map(([role, count]) => `${count} ${role}${count === 1 ? '' : 's'}`).join(', ')
        let firstRegion = ''
        for (const ancestor of kept < lines.length ? axAncestorsOf(lines, kept) : []) {
          const ref = /\[ref=(e\d+)\]/.exec(ancestor)
          if (ref) firstRegion = ref[1]
        }
        const firstOmittedRef = /\[ref=(e\d+)\]/.exec(omittedLines[0] || '')
        const regionHint = firstRegion ? `; first omitted lines are inside region ${firstRegion}` : (firstOmittedRef ? `; first omitted element is ${firstOmittedRef[1]}` : '')
        text += `${text ? '\n' : ''}- [truncated: ${omitted} more lines${summary ? ` (${summary} omitted)` : ''}${regionHint}${hardCap ? ', node cap reached' : ''}; call tab.ax.get({ maxChars: ${Math.min(60_000, maxChars * 2)} })${rootHint}]`
      }
    }
    return { text, truncated, nodeCount, refCount: refs.size, lineCount: lines.length, maxChars, mode: 'full' as const, changed: null, budgetExceeded, elapsedMs, empty }
  }
  const observe = (maxTextChars = 4_000, axMaxChars = 16_000, observeOptions: { preserveAxBaseline?: boolean } = {}) => {
    const textLimit = Math.max(0, Math.min(Number(maxTextChars) || 4_000, 20_000))
    const controls = collectVisible(INTERACTIVE_SELECTOR, 160, controlFromNode)
    const links = controls.filter((control) => control.role === 'link' || control.tag === 'a').slice(0, 80).map((control) => ({
      node_id: control.node_id,
      text: control.text || control.name,
      href: control.href || '',
      role: control.role,
      rect: control.rect,
    }))
    const buttons = controls.filter((control) => control.role === 'button' || control.tag === 'button').slice(0, 80).map((control) => ({
      node_id: control.node_id,
      text: control.text || control.name,
      type: control.type,
      role: control.role,
      label: control.label,
      aria: control.name,
      name: control.name,
      placeholder: '',
      rect: control.rect,
      disabled: control.disabled,
      expanded: control.expanded,
    }))
    const inputs = controls.filter((control) => ['input', 'textarea'].includes(control.tag)).slice(0, 80).map((control) => ({
      node_id: control.node_id,
      tag: control.tag,
      type: control.type,
      role: control.role,
      label: control.label,
      aria: control.name,
      name: control.name,
      placeholder: '',
      rect: control.rect,
      required: control.required,
      disabled: control.disabled,
      valueSummary: control.valueSummary,
    }))
    const selects = controls.filter((control) => control.tag === 'select').slice(0, 40).map((control) => ({
      node_id: control.node_id,
      tag: 'select',
      role: control.role,
      label: control.label,
      aria: control.name,
      name: control.name,
      rect: control.rect,
      required: control.required,
      disabled: control.disabled,
      expanded: control.expanded,
      options: control.options,
      valueSummary: control.valueSummary,
    }))
    const headings = collectVisible('h1,h2,h3,h4,h5,h6,[role="heading"]', 32, (node, rect) => ({
      node_id: nodeIdFor(node),
      role: roleFor(node) || 'heading',
      level: Number(node.getAttribute('aria-level') || node.tagName.slice(1)) || null,
      text: clean((node as HTMLElement).innerText || node.textContent || '', 240),
      rect,
    }))
    const surfaceSummary = (node: Element, rect: { x: number; y: number; width: number; height: number }) => ({
      node_id: nodeIdFor(node),
      ref: axRefFor(node),
      role: roleFor(node),
      tag: node.tagName.toLowerCase(),
      name: accessibleNameFor(node),
      text: clean((node as HTMLElement).innerText || node.textContent || '', 500),
      rect,
      expanded: node.getAttribute('aria-expanded') === 'true'
        ? true
        : node.getAttribute('aria-expanded') === 'false'
          ? false
          : null,
    })
    const dialogs = collectVisible('[role="dialog"],[role="alertdialog"],[aria-modal="true"]', 20, surfaceSummary)
    const popovers = collectVisible('[popover],[role="listbox"],[role="menu"],[data-radix-popper-content-wrapper],[data-state="open"],[data-headlessui-state~="open"]', 40, surfaceSummary)
    const toasts = collectVisible('[role="status"],[role="alert"],[aria-live],[data-sonner-toast],[data-toast],.toast', 30, surfaceSummary)
    const active = document.activeElement && document.activeElement instanceof Element
      ? controlFromNode(document.activeElement, visibleRect(document.activeElement) || { x: 0, y: 0, width: 0, height: 0 })
      : null
    return {
      url: location.href,
      title: document.title,
      viewport: viewport(),
      text: clean(document.body?.innerText || '', textLimit),
      ax: axSnapshot({ maxChars: axMaxChars, updateBaseline: observeOptions && observeOptions.preserveAxBaseline ? false : true }),
      activeElement: active,
      focusedElement: active,
      headings,
      controls,
      links,
      buttons,
      inputs,
      selects,
      dialogs,
      popovers,
      toasts,
    }
  }
  // Lean page snapshot for the post-action delta and `observe({ compact: true })`.
  // A small fraction of the full observation: top visible controls (id/role/name/
  // rect only — no duplicated link/button/input subsets, no page-text dump),
  // focus, and any open dialogs. Lets the agent skip the full-observation
  // monolith after most actions.
  const compactObserve = () => {
    const controls = collectVisible(INTERACTIVE_SELECTOR, 40, (node, rect) => ({
      node_id: nodeIdFor(node),
      ref: axRefFor(node),
      role: roleFor(node),
      name: clean(accessibleNameFor(node) || (node as HTMLElement).innerText || node.textContent || '', 80),
      rect,
    }))
    const activeEl = document.activeElement
    const focused = activeEl instanceof Element && activeEl !== document.body
      ? { node_id: nodeIdFor(activeEl), ref: axRefFor(activeEl), role: roleFor(activeEl), name: clean(accessibleNameFor(activeEl), 80) }
      : null
    const dialogs = collectVisible('[role="dialog"],[role="alertdialog"],[aria-modal="true"]', 5, (node, rect) => ({
      node_id: nodeIdFor(node),
      ref: axRefFor(node),
      role: roleFor(node),
      name: clean(accessibleNameFor(node), 80),
      rect,
    }))
    return {
      url: location.href,
      title: document.title,
      focused,
      controlCount: controls.length,
      controls,
      dialogs,
    }
  }
  // Page-observed facts: what the page itself shows as applied — URL query
  // params, checked facet inputs, pressed/selected toggles, removable filter
  // chips, non-default facet selects — plus a result count. This is the
  // harness-observed counterpart to the agent's own constraint claims: the
  // agent and the judges read filter state from the page, not from a `covers`.
  const FILTER_CONTAINER_SELECTOR = [
    'aside', '[role="complementary"]', 'fieldset', 'form[role="search"]',
    '[class*="filter" i]', '[id*="filter" i]', '[data-testid*="filter" i]', '[aria-label*="filter" i]',
    '[class*="facet" i]', '[id*="facet" i]', '[class*="refine" i]', '[id*="refine" i]',
    '[class*="sidebar" i]', '[id*="sidebar" i]',
  ].join(',')
  const TRACKING_PARAM = /^(utm_|gclid|fbclid|msclkid|_ga|_gl|mc_|ref_?$|cid$|sessionid$|sid$|token$)/i
  const RESULT_COUNT_PATTERN = /\b(\d{1,3}(?:[,.]\d{3})+|\d+)\s*\+?\s*(results?|items?|products?|listings?|matches|jobs|properties|homes|vehicles|cars|hotels|flights|recipes|reviews|deals|offers|stores|locations)\b/i
  const pageFacts = () => {
    const urlParams: Array<{ key: string; value: string }> = []
    try {
      for (const [key, value] of new URL(location.href).searchParams) {
        if (TRACKING_PARAM.test(key) || urlParams.length >= 25) continue
        urlParams.push({ key: clean(key, 40), value: clean(value, 80) })
      }
    } catch {
      // Opaque URLs carry no params.
    }
    const appliedFilters: Array<{ label: string; kind: string }> = []
    const seen = new Set<string>()
    let truncated = false
    const push = (label: unknown, kind: string) => {
      const text = clean(label, 80)
      if (!text) return
      const key = `${kind}:${text.toLowerCase()}`
      if (seen.has(key)) return
      if (appliedFilters.length >= 24) { truncated = true; return }
      seen.add(key)
      appliedFilters.push({ label: text, kind })
    }
    const inFilterContainer = (node: Element) => Boolean(node.closest(FILTER_CONTAINER_SELECTOR))
    const labelFor = (node: Element) => accessibleNameFor(node)
      || clean(((node.closest('label') as HTMLElement | null)?.innerText) || (node as HTMLElement).innerText || node.textContent || '', 80)
    const nodes = (selector: string, limit: number) => Array.from(document.querySelectorAll(selector)).slice(0, limit)
    for (const node of nodes('input[type="checkbox"]:checked, input[type="radio"]:checked, [role="checkbox"][aria-checked="true"], [role="radio"][aria-checked="true"], [role="switch"][aria-checked="true"], [role="menuitemcheckbox"][aria-checked="true"], [role="menuitemradio"][aria-checked="true"]', 400)) {
      if (!inFilterContainer(node)) continue
      const radio = node.getAttribute('type') === 'radio' || node.getAttribute('role') === 'radio' || node.getAttribute('role') === 'menuitemradio'
      push(labelFor(node), radio ? 'selected' : 'checked')
    }
    for (const node of nodes('[aria-pressed="true"], [role="tab"][aria-selected="true"], [role="option"][aria-selected="true"], [aria-current="true"]', 300)) {
      if (!isVisible(node)) continue
      if (!inFilterContainer(node) && node.getAttribute('role') === 'tab') continue
      push(labelFor(node), 'pressed')
    }
    for (const node of nodes('button[aria-label*="remove" i], button[aria-label*="clear" i], [role="button"][aria-label*="remove" i], button[title*="remove" i], a[aria-label*="remove" i]', 200)) {
      if (!isVisible(node)) continue
      const own = clean(node.getAttribute('aria-label') || node.getAttribute('title') || '', 80)
      const parentText = clean((node.parentElement as HTMLElement | null)?.innerText || '', 80)
      // "Remove Black filter. Selected." → "Black"; the chip's own text wins when
      // the parent is a whole toolbar (long) or unavailable.
      const normalizeChip = (value: string) => value
        .replace(/\b(remove|clear)( filter)?\b/gi, '')
        .replace(/\bfilter\b\.?\s*(selected\.?)?\s*$/i, '')
        .replace(/^[\s:×x,.-]+|[\s:×x,.-]+$/g, '')
        .trim()
      const label = normalizeChip(parentText && parentText.length <= 80 ? parentText : own) || normalizeChip(own) || own
      if (label && !/^(clear all|remove all|reset( all)?)$/i.test(label)) push(label, 'chip')
    }
    for (const node of nodes('select', 60)) {
      const select = node as HTMLSelectElement
      if (!isVisible(select) || !inFilterContainer(select) || select.selectedIndex <= 0) continue
      const option = select.selectedOptions?.[0]
      if (!option) continue
      push(`${clean(accessibleNameFor(select) || select.name || 'select', 40)}: ${clean(option.label || option.textContent || '', 60)}`, 'selected')
    }
    // What the agent typed into search boxes (plus search-like URL params):
    // the evidence class the judges reject when a filter was available.
    const searchQuery: Array<{ source: string; value: string }> = []
    for (const node of nodes('input[type="search"], [role="searchbox"], input[name*="search" i], input[id*="search" i], input[placeholder*="search" i], input[name="q"], input[name="query"], input[name="keyword"], input[name="keywords"], input[aria-label*="search" i]', 20)) {
      const value = clean((node as HTMLInputElement).value || '', 120)
      if (!value || searchQuery.some((entry) => entry.value === value)) continue
      searchQuery.push({ source: clean(accessibleNameFor(node) || node.getAttribute('name') || node.getAttribute('placeholder') || 'search', 40), value })
      if (searchQuery.length >= 4) break
    }
    for (const param of urlParams) {
      if (/^(q|query|search|searchterm|search_term|keyword|keywords|term|terms|s|k|text|find|searchtext|search_query|kw|srch)$/i.test(param.key) && !searchQuery.some((entry) => entry.value === param.value)) {
        searchQuery.push({ source: `url ${param.key}`, value: param.value })
      }
    }
    // A removable chip that merely echoes the search term (Google/Target show
    // the query as a chip) is search evidence, not an applied filter.
    if (searchQuery.length) {
      const queries = new Set(searchQuery.map((entry) => entry.value.toLowerCase()))
      for (let index = appliedFilters.length - 1; index >= 0; index -= 1) {
        const entry = appliedFilters[index]
        if (entry.kind === 'chip' && queries.has(entry.label.toLowerCase())) appliedFilters.splice(index, 1)
      }
    }
    // Visible, unapplied facets inside filter containers: tells the agent that
    // a filter for a constraint exists on this page.
    const availableFilters: Array<{ label: string; kind: string }> = []
    const seenAvailable = new Set<string>()
    const pushAvailable = (label: unknown, kind: string) => {
      const text = clean(label, 60)
      if (!text || seenAvailable.has(text.toLowerCase()) || availableFilters.length >= 40) return
      seenAvailable.add(text.toLowerCase())
      availableFilters.push({ label: text, kind })
    }
    for (const node of nodes('legend, fieldset > summary, [class*="filter" i] h2, [class*="filter" i] h3, [class*="filter" i] h4, [class*="facet" i] h2, [class*="facet" i] h3, [class*="facet" i] h4, [class*="facet" i] summary, [class*="filter" i] summary, [class*="filter" i] button[aria-expanded], [class*="facet" i] button[aria-expanded], aside h2, aside h3, aside button[aria-expanded]', 120)) {
      if (!isVisible(node) || !inFilterContainer(node)) continue
      pushAvailable(labelFor(node), 'facet')
    }
    for (const node of nodes('input[type="checkbox"]:not(:checked), input[type="radio"]:not(:checked), [role="checkbox"][aria-checked="false"], [role="radio"][aria-checked="false"]', 400)) {
      if (!inFilterContainer(node) || !isVisible(node)) continue
      pushAvailable(labelFor(node), 'option')
    }
    for (const node of nodes('select', 60)) {
      const select = node as HTMLSelectElement
      if (!isVisible(select) || !inFilterContainer(select) || select.selectedIndex > 0) continue
      pushAvailable(accessibleNameFor(select) || select.name || '', 'select')
    }
    // Chip-style filter bars (Google Shopping, Disney, Cookpad, Target): facets
    // live in a horizontal row of buttons/links/chips above the results, not in
    // an aside. Two signals, both outside nav/header/footer and the search form:
    //  (a) controls whose name is a facet dimension or a "Filter"/"Sort" opener,
    //  (b) rows of ≥3 sibling chips in a container that reads as chips/toolbar.
    const appliedLabels = new Set(appliedFilters.map((entry) => entry.label.toLowerCase()))
    const outsideChrome = (node: Element) => !node.closest('nav, header, footer, [role="navigation"], [role="banner"], [role="contentinfo"], form[role="search"], [role="search"]')
    const FACET_NAME = /^(filters?|all filters|more filters|refine|refine by|sort|sort by|sort & filter|filter & sort|price|price range|brands?|colou?r|size|sizes|ratings?|customer ratings?|reviews?|department|categor(?:y|ies)|condition|deals?|on sale|sale|discount|availability|in stock|shipping|delivery|pickup|distance|location|date|dates?|time|duration|year|years|model year|mileage|bedrooms?|bathrooms?|beds|baths|sq ?ft|square feet|home type|property type|type|style|material|features?|amenities|cuisine|dietary|diet|gender|age|stops|airlines?|class|cabin|seller|store|format|genre|language|platform|license)\b/i
    for (const node of nodes('button, [role="button"], a[href], [role="combobox"], [aria-haspopup], summary', 400)) {
      if (availableFilters.length >= 40) break
      if (!isVisible(node) || !outsideChrome(node) || inFilterContainer(node)) continue
      const label = clean(labelFor(node), 60)
      if (!label || label.length > 40 || appliedLabels.has(label.toLowerCase())) continue
      const popup = node.getAttribute('aria-haspopup')
      const opener = Boolean(popup && popup !== 'false') || node.hasAttribute('aria-expanded') || node.tagName.toLowerCase() === 'summary'
      // Whole-label facet names only: "Reviews" is a facet, "Reviews for Global
      // Gas Station" is a heading-like control (fleet-fvs-1007-r2 false positive).
      const facetName = FACET_NAME.test(label) && label.replace(/\s*\([^)]*\)\s*$/, '').split(/\s+/).length <= 3
      if (facetName || (opener && /^(all |more )?(filters?|sort( by)?|refine( by)?)$/i.test(label))) pushAvailable(label, 'chip')
    }
    if (availableFilters.length < 40) {
      const CHIP_ROW = /chip|pill|facet|filter|refine|toolbar|quick|tag|option|segment|choice/i
      for (const row of nodes('[role="toolbar"], [role="group"], [role="radiogroup"], [role="listbox"], ul, ol, div', 600)) {
        if (availableFilters.length >= 40) break
        if (!outsideChrome(row) || inFilterContainer(row)) continue
        const cls = `${row.getAttribute('class') || ''} ${row.getAttribute('id') || ''} ${row.getAttribute('role') || ''} ${row.getAttribute('aria-label') || ''}`
        if (!CHIP_ROW.test(cls)) continue
        const chips = Array.from(row.children).filter((child) => {
          const control = child.matches('button, a[href], [role="button"], [role="checkbox"], [role="radio"], [role="option"], label') ? child : child.querySelector(':scope > button, :scope > a[href], :scope > [role="button"], :scope > [role="checkbox"], :scope > [role="radio"], :scope > label')
          return Boolean(control) && isVisible(child) && clean((child as HTMLElement).innerText || child.textContent || '', 60).length <= 40
        })
        if (chips.length < 3 || chips.length > 40) continue
        for (const chip of chips) {
          const label = clean(labelFor(chip), 60)
          if (label && !appliedLabels.has(label.toLowerCase())) pushAvailable(label, 'chip')
          if (availableFilters.length >= 40) break
        }
      }
    }
    const main = (document.querySelector('main') as HTMLElement | null) || document.body
    const text = clean(main?.innerText || main?.textContent || '', 20_000)
    const count = text.match(RESULT_COUNT_PATTERN)
    return {
      url: location.href,
      title: clean(document.title, 120),
      ...(urlParams.length ? { urlParams } : {}),
      appliedFilters,
      ...(truncated ? { appliedFiltersTruncated: true } : {}),
      ...(searchQuery.length ? { searchQuery } : {}),
      ...(availableFilters.length ? { availableFilters } : {}),
      resultCount: count ? Number(count[1].replace(/[,.]/g, '')) : null,
      ...(count ? { resultCountText: clean(count[0], 60) } : {}),
    }
  }
  // Visible links matching text and/or href substrings, returned with locators —
  // replaces the agent's hand-rolled `querySelectorAll('a')` + map/filter scrape.
  const findLinks = (query: { text?: string; href?: string } = {}, limit = 50) => {
    const wantText = query && query.text ? foldText(query.text) : ''
    const wantHref = query && query.href ? clean(query.href).toLowerCase() : ''
    const out: Array<Record<string, unknown>> = []
    for (const node of collectVisible('a[href]', 300, (anchor) => anchor)) {
      const text = clean((node as HTMLElement).innerText || node.textContent || '', 200)
      const href = (node as HTMLAnchorElement).href || node.getAttribute('href') || ''
      if (wantText && !foldText(text).includes(wantText)) continue
      if (wantHref && !href.toLowerCase().includes(wantHref)) continue
      // `name` is the accessible name getByRole matches on (innerText is not);
      // `ref` is the tree handle when the node has been shown in a snapshot.
      out.push({ text, name: clean(accessibleNameFor(node), 160), ...(axHasRef(node) ? { ref: axRefFor(node) } : {}), href, node_id: nodeIdFor(node), cssPath: cssPathFor(node), rect: visibleRect(node) })
      if (out.length >= limit) break
    }
    return out
  }
  // Visible elements whose rendered text contains the query, smallest match
  // first (reuses the getByText resolver), returned with locators — replaces the
  // agent's hand-rolled text scans.
  const searchText = (query: string, limit = 30) => {
    const text = clean(query || '')
    if (!text) return []
    return resolve(document, { kind: 'text', value: text }).slice(0, Math.max(1, limit)).map((node) => ({
      node_id: nodeIdFor(node),
      cssPath: cssPathFor(node),
      ...(axHasRef(node) ? { ref: axRefFor(node) } : {}),
      role: roleFor(node),
      name: clean(accessibleNameFor(node), 80),
      text: clean(renderedTextFor(node), 160),
      rect: visibleRect(node),
    }))
  }
  // Parse a fetched/arbitrary HTML string into structured data using the page's
  // real DOMParser (which the workbench VM lacks). Returns title/links/text so
  // agents stop regex-scraping fetched HTML.
  const parseHtml = (html: string) => {
    const ParserCtor = window.DOMParser
    if (typeof ParserCtor !== 'function') return { error: 'DOMParser unavailable in this context' }
    let doc: Document
    try {
      doc = new ParserCtor().parseFromString(String(html ?? ''), 'text/html')
    } catch {
      return { error: 'failed to parse HTML' }
    }
    const links = Array.from(doc.querySelectorAll('a[href]')).slice(0, 100).map((anchor) => ({
      text: clean(anchor.textContent || '', 160),
      href: anchor.getAttribute('href') || '',
    }))
    const titleEl = doc.querySelector('title')
    return {
      title: clean(titleEl ? titleEl.textContent || '' : '', 200),
      links,
      text: clean((doc.body || doc.documentElement)?.textContent || '', 5_000),
    }
  }
  const viewport = () => ({
    width: Math.max(0, Number(window.innerWidth) || 0),
    height: Math.max(0, Number(window.innerHeight) || 0),
    deviceScaleFactor: Math.max(1, Number(window.devicePixelRatio) || 1),
    scrollX: Math.max(0, Number(window.scrollX) || 0),
    scrollY: Math.max(0, Number(window.scrollY) || 0),
  })
  const inspectPage = (options: { includeText?: boolean; maxTextChars?: number } = {}) => {
    const textLimit = Math.max(0, Math.min(Number(options.maxTextChars) || 2_000, 20_000))
    const textOf = (node: Element | null | undefined, limit = 2_000) => clean(
      (node as HTMLElement | null | undefined)?.innerText || node?.textContent || '',
      limit,
    )
    const controlSummary = (node: Element) => {
      const tag = node.tagName.toLowerCase()
      const type = (node.getAttribute('type') || tag).toLowerCase()
      if (tag === 'input' && type === 'hidden') return null
      const select = tag === 'select' ? node as HTMLSelectElement : null
      return {
        tag,
        type,
        id: node.getAttribute('id') || '',
        name: node.getAttribute('name') || '',
        label: labelTextFor(node),
        placeholder: node.getAttribute('placeholder') || '',
        // What getByRole/getByLabel match on (W3C accname); the raw aria-label
        // used to be reported as `ariaLabel`, which read as "use getByLabel".
        accessibleName: clean(accessibleNameFor(node), 160),
        role: roleFor(node),
        ...(axHasRef(node) ? { ref: axRefFor(node) } : {}),
        required: (node as HTMLInputElement).required === true,
        disabled: (node as HTMLInputElement).disabled === true,
        selector: selectorFor(node),
        ...(select ? { options: Array.from(select.options).map((option) => textOf(option, 500)) } : {}),
      }
    }
    const buttonSummary = (node: Element) => ({
      tag: node.tagName.toLowerCase(),
      type: (node.getAttribute('type') || (node.tagName.toLowerCase() === 'button' ? 'submit' : '')).toLowerCase(),
      text: node.tagName.toLowerCase() === 'input'
        ? clean(node.getAttribute('value') || node.getAttribute('aria-label') || '')
        : textOf(node),
      id: node.getAttribute('id') || '',
      name: node.getAttribute('name') || '',
      accessibleName: clean(accessibleNameFor(node), 160),
      ...(axHasRef(node) ? { ref: axRefFor(node) } : {}),
      disabled: (node as HTMLInputElement).disabled === true,
      inForm: !!node.closest('form'),
      selector: selectorFor(node),
    })
    const statusNode = document.querySelector('[role="status"], #status, .status, output, [aria-live]')
    const forms = Array.from(document.querySelectorAll('form')).map((form) => ({
      id: form.getAttribute('id') || '',
      name: form.getAttribute('name') || '',
      method: (form.getAttribute('method') || 'get').toLowerCase(),
      action: (form as HTMLFormElement).action || location.href,
      controls: Array.from(form.querySelectorAll('input, select, textarea, button'))
        .map((node) => controlSummary(node))
        .filter(Boolean),
    }))
    const result = {
      url: location.href,
      title: document.title,
      viewport: viewport(),
      note: 'Locators match `accessibleName`/`name`, not `text`/ids. `selector` and `node_id` values are valid for this document load only; `ref` values are tree handles for tab.ax.*.',
      headings: Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6')).map((heading) => ({
        level: Number(heading.tagName.slice(1)) || 0,
        text: textOf(heading),
      })),
      links: Array.from(document.querySelectorAll('a[href]'))
        .filter((link) => isVisible(link))
        .map((link) => ({
          text: textOf(link),
          name: clean(accessibleNameFor(link), 160),
          ...(axHasRef(link) ? { ref: axRefFor(link) } : {}),
          href: (link as HTMLAnchorElement).href,
        })),
      forms,
      buttons: Array.from(document.querySelectorAll('button,input[type="button"],input[type="submit"],input[type="reset"]'))
        .filter((button) => isVisible(button))
        .map((button) => buttonSummary(button)),
      statusText: textOf(statusNode),
    }
    return options.includeText === true
      ? {
        ...result,
        textExcerpt: clean(document.body?.innerText || '', textLimit),
      }
      : result
  }

  return {
    inspectPage,
    observe,
    axSnapshot,
    compactObserve,
    pageFacts,
    findLinks,
    searchText,
    parseHtml,
    performLocatorAction,
    performLocatorPrep,
    resolveDomNodeRect,
    scrollDomNode,
    selectModernControlOption,
    viewport,
    // Exposed for the settle-loop drift-guard test (see settle-loop.test.ts);
    // not part of the runtime callHelper surface.
    _settleInternals: { isFatalPrepError, runSettleLoop },
    // Exposed for the jsdom semantics tests (see playwright-semantics.test.ts);
    // not part of the runtime callHelper surface.
    _hitTargetInternals: { describeHitTarget, clickableElementFor },
    _semanticsInternals: { isVisible, isDisabled, isReadonly, checkedState, elementState, roleFor, accessibleNameFor, accessibleDescriptionFor, selectedState, pressedState, expandedState, levelFor },
    // Exposed for the obstruction-hint test (see locator-actions.test.ts); the
    // hit-test itself needs a layout engine, but the dismiss-control detection
    // is layout-independent and unit-testable.
    _obstructionInternals: {
      describeHitTarget,
      overlayContainerFor,
      dismissControlWithin,
      hitAccepted,
      deepElementFromPoint,
      visibleLocalPointFor,
      describeHiddenTarget,
      isHiddenForAria,
      composedContains,
      occlusionFor,
    },
    // Exposed for the no-match candidate-suggestion test (see locator-actions.test.ts).
    _resolveInternals: { suggestCandidates, describeNoMatch, searchCandidates },
    // Exposed for the accessibility-tree snapshot test (see ax-snapshot.test.ts).
    _axInternals: { axSnapshot, axNodeForRef, axRefFor, resolve },
  }
}

export { browserPageHelperFactory }

export const HELPER_FACTORY_SOURCE = `(() => (${browserPageHelperFactory.toString()})(${ELEMENT_TEXT_READER_SOURCE}, ${LOCATOR_SOURCE_SCRIPT}, ${AX_TREE_DIFF_SOURCE}))`
export const HELPER_INSTALL_SOURCE = `
(() => {
  const root = globalThis;
  if (!root.${RADIUS_HELPER_KEY}) {
    root.${RADIUS_HELPER_KEY} = (${HELPER_FACTORY_SOURCE})();
  }
})()
`
