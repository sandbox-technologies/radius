// Node 25+ defines its own localStorage/sessionStorage globals (undefined
// without --localstorage-file). Vitest won't replace a key that already
// exists, so the jsdom storage never reaches tests. Point them back at jsdom.
const dom = globalThis.jsdom
if (dom) {
  for (const key of ['localStorage', 'sessionStorage']) {
    Object.defineProperty(globalThis, key, { configurable: true, get: () => dom.window[key] })
  }
}
