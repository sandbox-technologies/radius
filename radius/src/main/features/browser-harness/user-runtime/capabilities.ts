export const BROWSER_RUN_TAB_CAPABILITIES = {
  observation: ['ax.get', 'ax.snapshot', 'observe', 'visibleDom', 'screenshot({ path?, format?, quality?, crop? })', 'inspect', 'inspectRoutes'],
  ax: {
    note: 'tab.ax.get() returns the accessibility tree the observation shows: one line per element ("- role \\"name\\" [state] [ref=eN]"), nested by hierarchy, text in reading order. Act on a ref directly; refs stay valid until the element is removed.',
    read: ['get({ maxChars?, root?, mode?: "full" | "diff" | "auto" })', 'snapshot()'],
    diff: 'The first tab.ax.get() on a document returns the whole tree; later calls return only added (+) and removed (-) lines with their unchanged ancestors for context. Pass { mode: "full" } to re-read everything.',
    afterAction: 'A cell that acts (click/fill/press/check/selectOption/goto) without reading the page afterwards returns `afterAction` { url, title, ax } automatically: the tree changes since your last snapshot, or the bounded full tree after a navigation. Read it instead of spending the next cell on tab.ax.get().',
    actions: ['click', 'dblclick', 'hover', 'fill', 'clear', 'replaceText', 'type', 'press', 'check', 'uncheck', 'selectOption', 'scrollIntoView', 'focus', 'innerText', 'textContent', 'getAttribute', 'inputValue', 'isVisible', 'isHidden', 'isEnabled', 'isDisabled', 'isEditable', 'isChecked', 'count', 'boundingBox', 'locator', 'ref (alias of locator: tab.ax.ref("e12") → locator)'],
    example: 'const tree = await tab.ax.get(); await tab.ax.fill("e14", "radius"); await tab.ax.press("e14", "Enter"); return await tab.ax.get({ maxChars: 8000 })',
  },
  query: ['searchPage', 'findText', 'findElements(selector) → element array (also .total, .showing, .text)'],
  nativeInput: ['click', 'doubleClick', 'move', 'drag', 'type', 'keypress', 'scroll'],
  domInput: ['click', 'doubleClick', 'scroll', 'type', 'keypress'],
  autofill: ['state', 'trigger', 'dismiss'],
  dialogs: ['list', 'accept', 'dismiss'],
  clipboard: ['readText', 'writeText', 'read', 'write'],
  storage: ['indexedDB.listDatabases', 'indexedDB.describeDatabase', 'indexedDB.sampleStore'],
  navigation: ['goto', 'goBack', 'goForward', 'reload', 'url', 'getURL', 'frames'],
  pdf: ['extractText(url?, { maxChars?, timeoutMs? }) → { url, pageCount, text, truncated, charCount }'],
  playwrightMouse: ['mouse.move', 'mouse.click', 'mouse.dblclick', 'mouse.down', 'mouse.up', 'mouse.wheel'],
  locators: ['locator', 'frameLocator (supports cross-origin & nested frames plus frameLocator(sel).ax.get/click/fill/press)', 'getByRole', 'getByText', 'getByLabel', 'getByPlaceholder', 'getByTestId'],
  locatorActions: [
    'click', 'dblclick', 'hover', 'fill', 'clear', 'replaceText', 'type', 'press', 'selectOption', 'check', 'uncheck', 'isChecked',
    'getAttribute', 'innerText', 'textContent', 'textSnapshot', 'innerHTML', 'inputValue', 'selectedValues', 'allTextContents', 'allInnerTexts',
    'isVisible', 'isHidden', 'isEnabled', 'isDisabled', 'isEditable', 'isFocused', 'isInViewport', 'setChecked', 'focus', 'blur',
    'selectText', 'pressSequentially', 'dispatchEvent', 'ariaSnapshot', 'ariaRole', 'computedStyle', 'boundingBox',
    'count', 'all', 'first', 'last', 'nth', 'filter', 'scrollIntoViewIfNeeded', 'waitFor', 'evaluate', 'evaluateAll',
  ],
  actionOptions: { click: 'force?, timeout?, after?', dblclick: 'force?, timeout?, after?', hover: 'force?, timeout?', press: 'modifiers?, timeout?, after?', fill: 'timeout?, after?', check: 'timeout?, after?', timeout: 'Playwright-style { timeout } (or timeoutMs) on click/fill/type/press/check/selectOption is the settle budget for the element to become actionable (100 ms–30 s; default 5 s).', unsupported: 'Unknown options fail before the action starts. force is unsupported for fill/check.', after: '{ target: locator, state: visible|hidden|attached|detached|checked|unchecked }; verifies state after one action within its bounded budget. A timeout does not undo an action.' },
  radiuswright: ['observe', 'controls', 'selectOption', 'expectPopup', 'dragAndDrop', 'setCombobox', 'setDate', 'setRange'],
  widgets: {
    targets: 'Each setter takes a locator (tab.radiuswright.* or tab.playwright.*), a CSS selector string, a RegExp or name for the control\'s accessible name, or { role, name } / { label } / { placeholder } / { text } / { selector }.',
    note: 'Composite setters for widgets that only change value through a commit protocol. Each re-reads the committed value and returns it; on failure it returns the observed options so your retry is informed. An autocomplete is not set until an option is selected — never press Enter to commit a suggestion.',
    setCombobox: 'await tab.radiuswright.setCombobox(tab.radiuswright.getByRole("combobox", { name: "Flying from" }), "Las Vegas", { choose: "Las Vegas (LAS)" }) → { ok, committed, chosen } | { ok:false, code, phase, availableChoices, selectionDispatched, pageChanged }; navigation suggestions require expectUrl (URL string or RegExp)',
    setDate: 'await tab.radiuswright.setDate(tab.radiuswright.getByLabel("Start date"), "2026-03-15", { monthName: "March", dayName: "15" }) → fills directly, else drives the picker popup',
    setRange: 'await tab.radiuswright.setRange({ minField: tab.radiuswright.getByPlaceholder("Min"), maxField: tab.radiuswright.getByPlaceholder("Max"), min: 25, max: 200, apply: tab.radiuswright.getByRole("button", { name: "Apply" }), verifyUrlParam: "price_max=200" })',
  },
  accountMemory: 'tab.rememberAccount({ expectedUrl, accountLabel? }) returns { remembered }. Use after confirming signed-in access from the visible page. The optional label is a visible email or @handle.',
  network: ['startCapture', 'collect', 'stop', 'captureResponses'],
  verification: {
    note: 'Verify outcomes against live page state, not against what your code returned: tab.expect(...) re-reads the page and auto-retries until the matcher holds or times out. Every successful browser_run result also carries `observed` (url params, applied filters, search query, available filters, result count) read from the page. Record exactly one tab.checkpoint({ claim, assert, decisive: true }) inside the final action cell; it captures the settled proof frame of the end state. No separate checkpoint cells.',
    checkpoint: ['claim', 'assert', 'decisive', 'note'],
    expect: [
      'toBeVisible', 'toBeHidden', 'toBeEnabled', 'toBeDisabled', 'toBeChecked', 'toBeEditable', 'toBeAttached', 'toBeEmpty', 'toBeFocused', 'toBeInViewport',
      'toHaveCount', 'toHaveCountGreaterThan', 'toHaveCountAtLeast',
      'toHaveText', 'toContainText', 'toHaveTableCell', 'toHaveValue', 'toHaveValues', 'toHaveClass', 'toContainClass', 'toHaveId', 'toHaveCSS', 'toHaveRole', 'toHaveAttribute', 'toHaveURL', 'toHaveTitle',
      'not.<matcher> negates any of the above (e.g. tab.expect(loc).not.toContainText("Sold out"))',
    ],
    text: 'locator.innerText()/textContent() return faithful, untruncated rendered/DOM values. locator.textSnapshot() captures both with source evidence and document/element identity. toHaveText/toContainText(expected, { useInnerText?, normalizeWhitespace? }) use DOM text by default; pass useInnerText:true when asserting rendered text. Strings normalize whitespace by default; regexes preserve it by default. Evidence records the exact comparison policy and excerpts. Unknown options fail. Set timeout with tab.expect(locator, { timeout }).',
    tableEvidence: 'For facts in a table, use tab.expect(tableOrPanel).toHaveTableCell({row: "exact row header", column: "exact column header"}, expectedTextOrRegex). Resolves merged cells and records headers, source context, and viewport position. Check relevant footnotes too. toContainText only checks presence. toBeVisible does not establish viewport inclusion; use toBeInViewport when claiming something is on screen.',
    example: 'await tab.expect(tab.radiuswright.getByText(/under \\$50/)).toBeVisible(); await tab.expect(tab.radiuswright.locator(".results .item")).toHaveCountGreaterThan(0); await tab.expect(tab).toHaveURL(/price_max=50/)',
  },
  workbench: {
    note: 'The browser_run cell is a web-flavored JS workbench, not a Node REPL and not the page.',
    globals: [
      'fetch', 'URL', 'URLSearchParams', 'Headers', 'Request', 'Response', 'Blob', 'File', 'FormData',
      'btoa', 'atob', 'TextEncoder', 'TextDecoder', 'crypto', 'structuredClone', 'queueMicrotask',
      'console', 'setTimeout', 'clearTimeout',
    ],
    unavailable: ['Buffer', 'process', 'require', 'window', 'document', 'location'],
  },
  pageEvaluation: {
    note: 'tab.playwright.evaluate / page.evaluate run in a read-only isolated world; document, window, and location are available there.',
    readonly: true,
  },
  guardrails: [
    'semantic credential access is unavailable: autofill.state excludes password/generated-password entries; autofill.accept and passwords.fillBestMatch return credential_api_unavailable without filling or submitting. This API gate does not sandbox other tools or prevent unrestricted-agent readback.',
    'page evaluation runs read-only in an isolated world: document.cookie reads empty, localStorage/sessionStorage/indexedDB are undefined, and writes to cookies/storage/globals/navigation are blocked',
    'use tab.playwright.evaluate(() => ...) for page DOM (document/window/location); workbench-level code has no document/window/location',
    'no hidden input/password/cookie/localStorage/sessionStorage/indexedDB token extraction; use tab.storage.indexedDB helpers only for bounded, current-origin metadata/samples',
    'navigation, clicks, and fetch are command-gated: the chat page and file: URLs are blocked',
    'browser_claim_tab cannot claim the chat page',
  ],
} as const

export type BrowserRunTabCapabilities = typeof BROWSER_RUN_TAB_CAPABILITIES

const NETWORK_BUFFER_CAPABILITIES = {
  note: 'The JSON a page fetches to fill itself in is kept per tab since it came under agent control, including the first load. Read it as data when you need many rows or exact values: one response often holds every result that the page shows a few at a time.',
  read: ['recent(query?) → newest first: [{ id, method, status, type, contentType, chars, ageMs, url, shape }]', 'json(idOrQuery) → parsed body', 'text(idOrQuery, { maxChars? }) → raw body'],
  query: '"text" looks in URLs and bodies (adds a snippet), a RegExp matches URLs, or { urlPattern?, contains?, max?, minChars?, allPages?, iframes? }',
  shape: 'shape outlines the JSON (keys, array lengths), so extract in the same cell instead of returning the body: (await tab.network.json(12)).data.results.map(r => [r.title, r.price])',
  capture: ['startCapture', 'collect', 'stop', 'captureResponses'],
} as const

/** What `browser.capabilities` reports; the network buffer adds its entry only when it is on. */
export function browserRunTabCapabilities(networkBuffer: boolean): Record<string, unknown> {
  return networkBuffer
    ? { ...BROWSER_RUN_TAB_CAPABILITIES, network: NETWORK_BUFFER_CAPABILITIES }
    : BROWSER_RUN_TAB_CAPABILITIES
}
