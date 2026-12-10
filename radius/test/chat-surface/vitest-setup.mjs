// Node 25+ defines its own localStorage/sessionStorage globals (undefined
// without --localstorage-file). Vitest won't replace a key that already
// exists, so the jsdom storage never reaches tests. Point them back at jsdom.
const dom = globalThis.jsdom
if (dom) {
  for (const key of ['localStorage', 'sessionStorage']) {
    if (globalThis[key] !== dom.window[key]) {
      Object.defineProperty(globalThis, key, {
        configurable: true, enumerable: true, writable: true, value: dom.window[key],
      })
    }
  }
}
