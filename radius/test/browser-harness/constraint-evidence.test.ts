import test from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM, VirtualConsole } from 'jsdom'

import { classifyConstraintEvidence, contentTokens, mergeEvidence } from '../../src/main/features/browser-harness/user-runtime/constraint-evidence.ts'
import { createConstraintStore } from '../../src/main/features/browser-harness/user-runtime/constraint-store.ts'
import { browserPageHelperFactory } from '../../src/main/features/browser-harness/page-session/helper-source.ts'

// Page-state grading of the constraint checklist (2026-10-06 fleet-250 review):
// constraints satisfied via the search box or an unapplied facet are weak;
// applied facets / URL params are page-backed.

const quietConsole = new VirtualConsole()
quietConsole.on('jsdomError', () => {})

const facts = {
  urlParams: [{ key: 'q', value: 'women blazer size M' }, { key: 'sort', value: 'price-asc' }, { key: 'color', value: 'black' }],
  appliedFilters: [{ label: 'Size: M', kind: 'checked' }, { label: 'On Sale', kind: 'chip' }],
  searchQuery: [{ source: 'Search products', value: 'women blazer size M' }],
  availableFilters: [{ label: 'Gender', kind: 'facet' }, { label: 'Women', kind: 'option' }, { label: 'Price', kind: 'facet' }, { label: '4 stars & up', kind: 'option' }],
}

test('contentTokens drops stopwords and currency noise', () => {
  assert.deepEqual(contentTokens("women's blazers under $2,400 per month"), ['women', 'blazers', 'price', '2400', 'month'])
})

test('an applied facet or a non-search URL param makes a constraint page-backed', () => {
  assert.equal(classifyConstraintEvidence('size M', facts).kind, 'filter')
  assert.equal(classifyConstraintEvidence('color: black', facts).kind, 'filter')
  assert.equal(classifyConstraintEvidence('on sale items', facts).kind, 'filter')
  assert.equal(classifyConstraintEvidence('cheapest first', facts).kind, 'filter', 'sort param backs a sort constraint')
})

test('a constraint that only appears in the search box is search-only, or filter-available when a matching facet is visible', () => {
  const women = classifyConstraintEvidence("women's blazers", facts)
  assert.equal(women.kind, 'filter-available')
  assert.match(women.via ?? '', /Gender|Women/)
  const noFacets = { ...facts, availableFilters: [] }
  assert.equal(classifyConstraintEvidence("women's blazers", noFacets).kind, 'search-only')
  assert.equal(classifyConstraintEvidence('rating 4 and above', facts).kind, 'filter-available')
})

test('constraints the page says nothing about are unobserved, and contradictory evidence replaces filters', () => {
  assert.equal(classifyConstraintEvidence('ships to Alaska', facts).kind, 'unobserved')
  assert.equal(mergeEvidence({ kind: 'filter', via: 'x' }, { kind: 'search-only' }).kind, 'search-only')
  assert.equal(mergeEvidence({ kind: 'search-only' }, { kind: 'filter', via: 'y' }).kind, 'filter')
})

function fakeSession() {
  return { taskConstraints: [] as Array<{ text: string; met: boolean; evidence?: { kind: 'filter' | 'search-only' | 'filter-available' | 'unobserved'; via?: string } }> }
}
const currentGuard = { isCurrent: () => true, noteStale: () => undefined, epoch: 1 } as unknown as Parameters<typeof createConstraintStore>[1]

test('the constraint store grades declared constraints from page facts and lists the weak ones', () => {
  const store = createConstraintStore(fakeSession() as unknown as Parameters<typeof createConstraintStore>[0], currentGuard)
  store.declare(["women's blazers", 'size M', 'cheapest first', 'ships to Alaska'])
  store.observe(facts)
  const snapshot = store.snapshot()!
  assert.deepEqual(snapshot.pageEvidence?.filter, ['size M', 'cheapest first'])
  assert.deepEqual(snapshot.pageEvidence?.filterAvailable, ["women's blazers"])
  assert.deepEqual(snapshot.pageEvidence?.unobserved, ['ships to Alaska'])
  assert.equal(snapshot.pageEvidence?.weak.length, 1)
  assert.match(snapshot.pageEvidence?.weak[0].evidence ?? '', /filter-available/)
})

test('pageFacts reports the search query and the visible unapplied facets', () => {
  const dom = new JSDOM(`<!doctype html><html><head><title>Shop</title></head><body>
    <form role="search"><input type="search" aria-label="Search products" value="women blazer size M"></form>
    <aside class="filters">
      <fieldset><legend>Gender</legend><label><input type="radio" name="g"> Women</label><label><input type="radio" name="g"> Men</label></fieldset>
      <fieldset><legend>Size</legend><label><input type="checkbox" checked> M</label><label><input type="checkbox"> L</label></fieldset>
      <label>Sort <select name="sort"><option>Relevance</option><option>Price</option></select></label>
    </aside><main><p>8 results</p></main></body></html>`, { url: 'https://shop.test/s?q=women+blazer+size+M', virtualConsole: quietConsole })
  const g = globalThis as Record<string, unknown>
  const prev = { window: g.window, document: g.document, CSS: g.CSS, location: g.location }
  g.window = dom.window; g.document = dom.window.document; g.CSS = dom.window.CSS; g.location = dom.window.location
  // jsdom has no layout: give elements a box so the visibility gate passes.
  const proto = dom.window.Element.prototype as Element & { getBoundingClientRect: () => DOMRect }
  const originalRect = proto.getBoundingClientRect
  proto.getBoundingClientRect = function () { return { x: 10, y: 10, width: 100, height: 20, top: 10, left: 10, right: 110, bottom: 30 } as DOMRect }
  try {
    const helper = browserPageHelperFactory() as unknown as { pageFacts: () => Record<string, unknown> }
    const facts = helper.pageFacts() as { searchQuery?: Array<{ source: string; value: string }>; availableFilters?: Array<{ label: string; kind: string }>; appliedFilters: Array<{ label: string }> }
    assert.deepEqual(facts.searchQuery, [{ source: 'Search products', value: 'women blazer size M' }])
    assert.deepEqual(facts.appliedFilters.map((f) => f.label), ['M'])
    const labels = (facts.availableFilters ?? []).map((f) => f.label)
    for (const expected of ['Gender', 'Women', 'Men', 'Size', 'L', 'Sort']) assert.ok(labels.includes(expected), `expected ${expected} in ${labels.join(', ')}`)
    assert.ok(!labels.includes('M'), 'the applied option is not listed as available')
  } finally {
    proto.getBoundingClientRect = originalRect
    g.window = prev.window; g.document = prev.document; g.CSS = prev.CSS; g.location = prev.location
  }
})

// --- approximate ranges and chip-style facets (2026-10-07 follow-up) ----------

test('a preset bucket whose numbers differ from the requested range grades as approximate', () => {
  const price = { appliedFilters: [{ label: '$0 – $40', kind: 'chip' }] }
  assert.equal(classifyConstraintEvidence('price under $20', price).kind, 'approximate')
  assert.equal(classifyConstraintEvidence('price between $25 and $60', { appliedFilters: [{ label: 'Under $25', kind: 'chip' }] }).kind, 'approximate')
  assert.equal(classifyConstraintEvidence('price between $25 and $60', { appliedFilters: [{ label: '$25 - $60', kind: 'chip' }] }).kind, 'filter')
  assert.equal(classifyConstraintEvidence('capacity over 2TB', { appliedFilters: [{ label: '12TB and More', kind: 'checked' }] }).kind, 'approximate')
  assert.equal(classifyConstraintEvidence('screen size 33–49 inch', { appliedFilters: [{ label: '40 inches or more', kind: 'checked' }] }).kind, 'approximate')
  assert.equal(classifyConstraintEvidence('rating 4 stars and up', { appliedFilters: [{ label: '4 Stars & Up', kind: 'checked' }] }).kind, 'filter')
  assert.equal(classifyConstraintEvidence('model years 2004 to 2012', { urlParams: [{ key: 'year', value: '2004-2012' }] }).kind, 'filter')
  // A different dimension never triggers approximate.
  assert.notEqual(classifyConstraintEvidence('price under $20', { appliedFilters: [{ label: '4 Stars & Up', kind: 'checked' }] }).kind, 'approximate')
})

test('a short facet label contained in the constraint is that constraint\'s facet', () => {
  assert.equal(classifyConstraintEvidence('black drip coffee makers', { appliedFilters: [{ label: 'Black', kind: 'pressed' }] }).kind, 'filter')
  const chips = { searchQuery: [{ source: 'q', value: 'black drip coffee makers' }], availableFilters: [{ label: 'Black', kind: 'chip' }, { label: 'On sale', kind: 'chip' }] }
  const graded = classifyConstraintEvidence('black drip coffee makers', chips)
  assert.equal(graded.kind, 'filter-available')
  assert.match(graded.via ?? '', /Black/)
})

test('approximate ranges are graded in pageEvidence', () => {
  const store = createConstraintStore(fakeSession() as unknown as Parameters<typeof createConstraintStore>[0], currentGuard)
  store.declare(['price between $25 and $60'])
  store.observe({ appliedFilters: [{ label: 'Under $25', kind: 'chip' }] })
  assert.deepEqual(store.snapshot()?.pageEvidence?.approximate, ['price between $25 and $60'])
})

test('pageFacts finds chip-style facets and Filter/Sort openers outside a sidebar, and skips nav links', () => {
  const dom = new JSDOM(`<!doctype html><html><head><title>Shop</title></head><body>
    <nav><a href="/deals">Deals</a><a href="/brands">Brands</a></nav>
    <form role="search"><input type="search" aria-label="Search" value="black drip coffee makers"></form>
    <div class="chips-row">
      <button aria-haspopup="dialog">Filters</button>
      <button aria-pressed="true">On sale</button>
      <button aria-pressed="false">Black</button>
      <button aria-pressed="false">Under $25</button>
      <button aria-pressed="false">$25 – $60</button>
    </div>
    <button aria-haspopup="menu" aria-expanded="false">Sort by</button>
    <div id="applied"><button aria-label="Remove black drip coffee makers filter. Selected.">black drip coffee makers ×</button></div>
    <main><p>120 results</p><button>Add to cart</button></main></body></html>`, { url: 'https://shop.test/s?q=black+drip+coffee+makers', virtualConsole: quietConsole })
  const g = globalThis as Record<string, unknown>
  const prev = { window: g.window, document: g.document, CSS: g.CSS, location: g.location }
  g.window = dom.window; g.document = dom.window.document; g.CSS = dom.window.CSS; g.location = dom.window.location
  const proto = dom.window.Element.prototype as Element & { getBoundingClientRect: () => DOMRect }
  const originalRect = proto.getBoundingClientRect
  proto.getBoundingClientRect = function () { return { x: 10, y: 10, width: 100, height: 20, top: 10, left: 10, right: 110, bottom: 30 } as DOMRect }
  try {
    const helper = browserPageHelperFactory() as unknown as { pageFacts: () => { appliedFilters: Array<{ label: string }>; availableFilters?: Array<{ label: string; kind: string }> } }
    const facts = helper.pageFacts()
    assert.deepEqual(facts.appliedFilters.map((f) => f.label), ['On sale'], 'the query echo chip is search evidence, not an applied filter')
    const labels = (facts.availableFilters ?? []).map((f) => f.label)
    for (const expected of ['Filters', 'Black', 'Under $25', '$25 – $60', 'Sort by']) assert.ok(labels.includes(expected), `expected ${expected} in ${labels.join(', ')}`)
    assert.ok(!labels.includes('On sale'), 'applied chips are not available')
    assert.ok(!labels.includes('Deals') && !labels.includes('Brands'), 'nav links are not facets')
    assert.ok(!labels.includes('Add to cart'))
  } finally {
    proto.getBoundingClientRect = originalRect
    g.window = prev.window; g.document = prev.document; g.CSS = prev.CSS; g.location = prev.location
  }
})

test('facet result counts never match a constraint\'s numbers', () => {
  const facts = { searchQuery: [{ source: 'q', value: 'red wine' }], availableFilters: [{ label: '2023 (25)', kind: 'option' }, { label: 'United States (0)', kind: 'option' }, { label: '2021 (15)', kind: 'option' }] }
  assert.notEqual(classifyConstraintEvidence('age 25 (21+)', facts).kind, 'filter-available')
  assert.notEqual(classifyConstraintEvidence('unit price: $15-$20', facts).kind, 'filter-available')
  assert.equal(classifyConstraintEvidence('country: United States', facts).kind, 'filter-available', 'the real facet still matches by words')
  assert.equal(classifyConstraintEvidence('vintage 2023', { appliedFilters: [{ label: '2023 (25)', kind: 'checked' }] }).kind, 'filter')
})


test('split URL bounds are graded together, with facet identity and bound direction preserved', () => {
  const grade = (pairs: Array<[string, string]>, constraint = 'price $25–$60') => classifyConstraintEvidence(constraint, {
    urlParams: pairs.map(([key, value]) => ({ key, value })),
  }).kind
  assert.equal(grade([['price_min', '25'], ['price_max', '60']]), 'filter')
  assert.equal(grade([['maxPrice', '60'], ['minPrice', '25']]), 'filter')
  assert.equal(grade([['price[min]', '25.00'], ['price[max]', '60']]), 'filter')
  for (const pairs of [
    [['price_min', '25'], ['price_max', '100']],
    [['price_min', '60'], ['price_max', '25']],
    [['price_min', '25']],
    [['price_min', '25'], ['rating_max', '60']],
    [['price_min', '25'], ['price_min', '60']],
  ] as Array<Array<[string, string]>>) assert.equal(grade(pairs), 'approximate', JSON.stringify(pairs))
  assert.equal(grade([['rating_min', '25'], ['rating_max', '60']]), 'unobserved')
  assert.equal(grade([['price_max', '60']], 'price under $60'), 'filter')
  assert.equal(grade([['price_min', '60']], 'price under $60'), 'approximate')
})

test('changed or removed filters invalidate old coverage, while detail pages expose historical proof', () => {
  const store = createConstraintStore(fakeSession() as unknown as Parameters<typeof createConstraintStore>[0], currentGuard)
  const constraint = 'price $25–$60'
  const search = 'https://shop.test/search'
  const applied = { url: search, appliedFilters: [{ label: '$25–$60', kind: 'chip' }] }
  store.declare([constraint])
  store.cover([constraint])
  store.observe(applied)
  assert.equal(store.snapshot()!.met, 1)
  store.observe({ url: 'https://shop.test/product/alpha', appliedFilters: [], availableFilters: [] })
  assert.equal(store.snapshot()!.met, 1, 'navigating to an item does not erase proven search history')
  assert.deepEqual(store.snapshot()!.pageEvidence!.filter, [])
  assert.equal(store.snapshot()!.pageEvidence!.historicalFilter?.[0].scope, search)
  store.observe({ url: search, appliedFilters: [{ label: '$25–$100', kind: 'chip' }] })
  assert.equal(store.snapshot()!.met, 0)
  assert.equal(store.snapshot()!.pageEvidence!.weak.length, 1)
  store.observe(applied)
  store.cover([constraint])
  store.observe({ url: search, appliedFilters: [], availableFilters: [] })
  assert.equal(store.snapshot()!.met, 0, 'removing filters on the original page invalidates even old covers')
  assert.equal(store.snapshot()!.pageEvidence!.weak.length, 1, 'removal also reaches the optional release gate')
  store.cover([constraint])
  store.observe({ url: search })
  assert.equal(store.snapshot()!.met, 0, 'another cover cannot revive missing filter proof')
  store.observe(applied)
  store.observe({ url: 'https://other.test/product/alpha' })
  assert.equal(store.snapshot()!.met, 0, 'proof is not carried to unrelated sites')
  store.observe(applied)
  store.observe({ url: 'https://shop.test/search/other', searchQuery: [{ source: 'search', value: 'chairs' }] })
  assert.equal(store.snapshot()!.met, 0, 'another search must establish its own filters')
})


test('applied dimensions cannot substitute for the requested value', () => {
  for (const [constraint, right, wrong] of [['size M', 'Size: M', 'Size: L'], ['color black', 'Color: Black', 'Color: Red'], ['brand Nike', 'Brand: Nike', 'Brand: Adidas'], ['brand New Balance', 'Brand: New Balance', 'Brand: New Look']]) {
    for (const applied of [true, false]) {
      const evidence = (value: string) => classifyConstraintEvidence(constraint, applied ? { appliedFilters: [{ label: value, kind: 'chip' }] } : { urlParams: [{ key: 'facet', value }] }).kind
      assert.equal(evidence(right), 'filter')
      assert.notEqual(evidence(wrong), 'filter')
    }
  }
  assert.equal(classifyConstraintEvidence('size M', { appliedFilters: [{ label: 'M', kind: 'checked' }] }).kind, 'filter')
})

test('numeric chips must preserve the requested bound direction and range', () => {
  for (const [constraint, label, kind] of [
    ['price under $40', '$40 and up', 'approximate'], ['price over $40', 'Under $40', 'approximate'],
    ['price under $40', 'Under $40', 'filter'], ['price under $40', '$0–$40', 'filter'],
    ['price under $40', '$20–$40', 'approximate'], ['price above $40', '$40–$60', 'approximate'],
    ['rating 4 and above', '4 Stars & Up', 'filter'],
    ['price at most $40', 'Under $40', 'filter'], ['price up to $40', 'Under $40', 'filter'],
    ['price up to $40', '$40+', 'approximate'], ['price above $40', '$40+', 'filter'],
  ]) assert.equal(classifyConstraintEvidence(constraint, { appliedFilters: [{ label, kind: 'chip' }] }).kind, kind, `${constraint}: ${label}`)
})

test('sort evidence verifies both the requested field and direction', () => {
  for (const [constraint, right, wrong] of [
    ['cheapest first', 'price-asc', 'price-desc'], ['cheapest first', 'price-asc', 'relevance'],
    ['highest rating', 'rating-desc', 'price-desc'], ['newest first', 'date-desc', 'date-asc'],
  ]) {
    assert.equal(classifyConstraintEvidence(constraint, { urlParams: [{ key: 'sort', value: right }] }).kind, 'filter')
    assert.notEqual(classifyConstraintEvidence(constraint, { urlParams: [{ key: 'sort', value: wrong }] }).kind, 'filter')
  }
  assert.equal(classifyConstraintEvidence('cheapest first', { appliedFilters: [{ label: 'Price: Low to High', kind: 'chip' }] }).kind, 'filter')
  assert.notEqual(classifyConstraintEvidence('cheapest first', { appliedFilters: [{ label: 'Price: High to Low', kind: 'chip' }] }).kind, 'filter')
})

test('numeric proof preserves units across applied labels and URL values', () => {
  const cases: Array<[string, string, string]> = [
    ['capacity over 2TB', '2GB and More', 'approximate'],
    ['capacity over 2TB', '2TB and More', 'filter'],
    ['capacity over 2TB', '2 terabytes and More', 'filter'],
    ['capacity over 2TiB', 'Capacity over 2GiB', 'approximate'],
    ['capacity over 2TiB', 'Capacity over 2tebibytes', 'filter'],
    ['capacity over 2TiB', 'Capacity over 2TB', 'approximate'],
    ['capacity 2–4TB', '2–4GB', 'approximate'],
    ['capacity 2–4TB', '2–4 terabytes', 'filter'],
    ['capacity over 2TB', 'Capacity over 2', 'approximate'],
    ['screen size 33–49 inch', '33–49 cm', 'approximate'],
    ['screen size 33–49 inch', '33–49 inches', 'filter'],
    ['distance under 5 miles', 'Under 5 km', 'approximate'],
    ['distance under 5 miles', 'Under 5 mi', 'filter'],
    ['frequency over 2GHz', '2MHz and More', 'approximate'],
    ['time under 5 hours', 'Under 5 minutes', 'approximate'],
    ['price under $40', 'Under £40', 'approximate'],
    ['price under $40', 'Under 40 USD', 'filter'],
  ]
  for (const [constraint, label, expected] of cases) {
    for (const facts of [{ appliedFilters: [{ label, kind: 'chip' }] }, { urlParams: [{ key: 'facet', value: label }] }]) {
      assert.equal(classifyConstraintEvidence(constraint, facts).kind, expected, `${constraint}: ${label}`)
    }
  }
  const store = createConstraintStore(fakeSession() as unknown as Parameters<typeof createConstraintStore>[0], currentGuard)
  store.declare(['capacity over 2TB'])
  store.observe({ appliedFilters: [{ label: '2GB and More', kind: 'chip' }] })
  assert.equal(store.snapshot()?.met, 0)
})

test('split bounds do not infer missing units or combine incompatible unit facets', () => {
  const grade = (pairs: Array<[string, string]>, constraint = 'capacity over 2TB') => classifyConstraintEvidence(constraint, {
    urlParams: pairs.map(([key, value]) => ({ key, value })),
  }).kind
  assert.equal(grade([['min_capacity_gb', '2']]), 'approximate')
  assert.equal(grade([['min_capacity', '2']]), 'approximate')
  assert.equal(grade([['min_capacity_tb', '2']]), 'filter')
  assert.equal(grade([['minCapacityTerabytes', '2']]), 'filter')
  assert.equal(grade([['min_capacity_tib', '2']], 'capacity over 2TiB'), 'filter')
  assert.equal(grade([['capacity_gb_min', '2'], ['capacity_gb_max', '4']], 'capacity 2–4TB'), 'approximate')
  assert.equal(grade([['capacity_tb_min', '2'], ['capacity_tb_max', '4']], 'capacity 2–4TB'), 'filter')
  assert.equal(grade([['capacity_tb_min', '2'], ['capacity_gb_max', '4']], 'capacity 2–4TB'), 'approximate')
})
