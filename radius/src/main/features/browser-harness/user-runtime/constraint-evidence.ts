/**
 * Page-state evidence for the agent's declared task constraints.
 *
 * The constraint checklist used to be marked "met" only by the agent's own
 * checkpoint `covers`, which the agent also wrote — so in fleet-250-1006 the
 * decisive checkpoint passed in 38 of 40 judged failures and the checklist read
 * "all met" in 22 of them. The judge's most common objection was that a
 * constraint the site exposes as a filter had been satisfied by typing it into
 * the search box or by picking an item that happened to match. This module
 * classifies each constraint against what the page itself shows (`pageFacts`):
 *
 *   filter            an applied filter chip / checked facet / non-search URL
 *                     param carries the constraint's words → page-backed
 *   search-only       the words appear only in the search query / `q=` param
 *   filter-available  not applied, but a visible, unapplied facet matches the
 *                     constraint (e.g. constraint "women's", facet "Gender")
 *   unobserved        nothing on the page speaks to it (info-only constraints,
 *                     or the site has no such control)
 *
 * The result is echoed every cell as `taskConstraints.pageEvidence`.
 */

export type ConstraintEvidenceKind = 'filter' | 'approximate' | 'search-only' | 'filter-available' | 'unobserved'

export type ConstraintEvidence = { kind: ConstraintEvidenceKind; via?: string; scope?: string; historical?: boolean; filterPage?: boolean; invalidated?: boolean }

export type PageFactsLike = {
  url?: string
  urlParams?: Array<{ key: string; value: string }>
  appliedFilters?: Array<{ label: string; kind: string }>
  searchQuery?: Array<{ source: string; value: string }>
  availableFilters?: Array<{ label: string; kind: string }>
}

const STOPWORDS = new Set([
  'the', 'a', 'an', 'of', 'in', 'on', 'at', 'to', 'for', 'with', 'and', 'or', 'is', 'are', 'be', 'by', 'from', 'that', 'this',
  'than', 'then', 'as', 'it', 'its', 'into', 'per', 'any', 'all', 'only', 'exactly', 'exact', 'should', 'must', 'has', 'have',
  'which', 'who', 'whose', 'where', 'when', 'one', 'item', 'items', 'result', 'results', 'listing', 'listings', 'product', 'products',
  'within', 'under', 'over', 'above', 'below', 'between', 'up', 'down', 'least', 'more', 'less', 'minimum', 'maximum', 'min', 'max',
  'range', 'option', 'options', 'filter', 'filters', 'filtered', 'set', 'select', 'selected', 'choose', 'apply', 'applied', 'show',
])
const SEARCH_PARAM = /^(q|query|search|searchterm|search_term|keyword|keywords|term|terms|s|k|text|find|searchtext|search_query|kw|srch)$/i
const SORT_PARAM = /sort|order|orderby|order_by|sortby|sort_by|ranking|rank/i
const SORT_WORDS = new Set(['cheapest', 'lowest', 'highest', 'most', 'fewest', 'newest', 'latest', 'oldest', 'best', 'top', 'sort', 'sorted', 'ascending', 'descending', 'popular', 'relevance', 'recent'])
// Facet names that make a constraint "filter-available" when they appear as an
// unapplied facet: the constraint mentions the dimension, the page offers it.
const FACET_SYNONYMS: Array<[RegExp, RegExp]> = [
  [/\b(size|sizes|xs|s|m|l|xl|xxl|small|medium|large)\b/i, /\bsize/i],
  [/\b(color|colour|black|white|red|blue|green|pink|grey|gray|brown|silver|gold|stainless)\b/i, /\bcolou?r|finish/i],
  [/\b(price|\$|usd|dollar|dollars|cheap|cheaper|cheapest|budget|cost|costs|under|below|over|above)\b/i, /\bprice|cost|budget/i],
  [/\b(rating|rated|stars?|reviews?)\b/i, /\brating|stars?|review/i],
  [/\b(women|women's|womens|men|men's|mens|female|male|gender|unisex|kids|girls|boys)\b/i, /\bgender|women|men|sex\b/i],
  [/\b(brand|brands)\b/i, /\bbrand/i],
  [/\b(miles?|km|radius|distance|within|near|nearby)\b/i, /\bdistance|radius|miles?|location|within/i],
  [/\b(date|dates|today|tomorrow|week|month|year|\d{4}|posted|listed|days?)\b/i, /\bdate|time|posted|listed|days?|when/i],
  [/\b(bed|beds|bedroom|bedrooms|bath|baths|bathroom|bathrooms|sq|sqft|square|feet|acres?)\b/i, /\bbed|bath|sq|square|feet|acre/i],
  [/\b(free shipping|in stock|available|availability|pickup|delivery|sale|on sale|discount|deal|deals|clearance)\b/i, /\bavailab|stock|ship|pickup|deliver|sale|discount|deal|clearance/i],
]

export function contentTokens(value: string): string[] {
  return (value.toLowerCase().replace(/(\d),(?=\d{3}\b)/g, '$1').replace(/[$€£]/g, ' price ').replace(/,/g, ' ').replace(/[–—]/g, '-').match(/[a-z0-9][a-z0-9'+.-]*/g) ?? [])
    // Split ranges before attached units: "2-4tb" → "2", "4", "tb".
    .flatMap((token) => token.includes('-') && /\d/.test(token) ? token.split('-') : [token])
    .flatMap((token) => { const m = /^(\d+(?:\.\d+)?)([a-z]+)$/.exec(token); return m ? [m[1], m[2]] : [token] })
    .map((token) => token.replace(/^'+|['+.-]+$/g, '').replace(/'s$/, ''))
    .filter((token) => token && !STOPWORDS.has(token))
}

// Unit / dimension words, canonicalised so "$", "usd" and "price" compare equal
// and "in", "inch", "inches" compare equal. Two labels are "about the same
// dimension" when they share a canonical unit or any other content token.
const DIMENSION: Array<[RegExp, string]> = [
  [/^(size|sizes)$/, 'size'],
  [/^(color|colour|finish)$/, 'color'],
  [/^(brand|brands)$/, 'brand'],
  [/^(gender|sex)$/, 'gender'],
  [/^(price|usd|dollars?|cost|budget)$/, 'price'],
  [/^(tb|gb|mb|terabytes?|gigabytes?|storage|capacity)$/, 'storage'],
  [/^(in|inch|inches|"|cm|mm|ft|feet|foot)$/, 'length'],
  [/^(stars?|rating|ratings|rated)$/, 'stars'],
  [/^(mi|mile|miles|km|kilometers?|radius|distance)$/, 'distance'],
  [/^(hz|khz|ghz|mhz)$/, 'frequency'],
  [/^(year|years|yr|model)$/, 'year'],
  [/^(bed|beds|bedroom|bedrooms)$/, 'beds'],
  [/^(bath|baths|bathroom|bathrooms)$/, 'baths'],
  [/^(sq|sqft|square|acre|acres)$/, 'area'],
  [/^(am|pm|hour|hours|hr|hrs|minute|minutes|min|mins)$/, 'time'],
  [/^(percent|pct|off)$/, 'percent'],
]
function dimensionsOf(tokens: string[]): Set<string> {
  const out = new Set<string>()
  for (const token of tokens) for (const [rx, name] of DIMENSION) if (rx.test(token)) out.add(name)
  return out
}
const numbersOf = (tokens: string[]): string[] => tokens.filter((token) => /^\d+(?:\.\d+)?$/.test(token)).map((token) => String(Number(token)))
// "2004–2012", "before 23:00", "33-49 inch": times like 23:00 become "23".
export function constraintNumbers(constraint: string): string[] {
  return numbersOf(contentTokens(constraint.replace(/(\d{1,2}):(\d{2})/g, '$1')))
}

function tokenSet(values: string[]): Set<string> {
  const set = new Set<string>()
  for (const value of values) for (const token of contentTokens(value)) set.add(token)
  return set
}

/** How many of the constraint's content tokens appear in the label's tokens. */
function overlap(constraint: string[], labelTokens: Set<string>): number {
  let matched = 0
  for (const token of constraint) {
    if (labelTokens.has(token)) matched += 1
  }
  return matched
}

// Facet labels carry result counts — "United States (0)", "2023 (25)" — whose
// digits must never match a constraint's numbers (fleet-fvs-1007-r2 graded
// "age 25" against "2023 (25)"). Strip trailing parenthesised counts.
export function stripFacetCount(label: string): string {
  return label.replace(/\s*\((?:\d[\d,.]*\+?|\d+\s*(?:results?|items?))\)\s*$/i, '').trim()
}

function matches(constraintTokens: string[], label: string): boolean {
  const labelTokens = tokenSet([stripFacetCount(label)])
  if (!labelTokens.size) return false
  const wantedDimensions = dimensionsOf(constraintTokens)
  const labelDimensions = dimensionsOf([...labelTokens])
  if (wantedDimensions.size && labelDimensions.size && ![...wantedDimensions].some(dim => labelDimensions.has(dim))) return false
  // A dimension name alone cannot prove its value (Size: L is not size M).
  const values = constraintTokens.filter(token => dimensionsOf([token]).size === 0)
  if (values.length && !overlap(values, labelTokens)) return false
  // Explicit scalar facets need their whole value: Brand New Look must not
  // prove Brand New Balance just because both contain New.
  const scalarFacet = ['color', 'brand', 'gender'].some(dimension => wantedDimensions.has(dimension))
    || (wantedDimensions.has('size') && !wantedDimensions.has('length'))
  if (scalarFacet && values.some(token => !labelTokens.has(token))) return false
  if (values.some(token => token.length === 1 && !labelTokens.has(token))) return false
  const matched = overlap(constraintTokens, labelTokens)
  if (!matched) return false
  const numeric = constraintTokens.some((token) => /\d/.test(token) && labelTokens.has(token))
  // A short facet label fully contained in the constraint ("Black" in "black
  // drip coffee makers", "On Sale" in "on sale items") is that constraint's facet.
  const wordTokens = [...labelTokens].filter((token) => !/^\d/.test(token))
  const labelContained = wordTokens.length > 0 && wordTokens.length <= 3 && wordTokens.every((token) => constraintTokens.includes(token))
  return numeric || labelContained || matched >= Math.ceil(constraintTokens.length / 2) || matched >= 2
}

function isSortConstraint(tokens: string[]): boolean {
  return tokens.some((token) => SORT_WORDS.has(token))
}

// Preserve the direction as well as the numeric value of an applied bound.
function numericBounds(text: string): { lower?: string; upper?: string; exact?: string } | undefined {
  const numbers = constraintNumbers(text)
  if (numbers.length === 2) return { lower: numbers[0], upper: numbers[1] }
  if (numbers.length !== 1) return
  const upTo = /\bup to\b/i.test(text)
  const lower = /\b(over|above|least|minimum|min|gte|more)\b|\d\s*\+/i.test(text)
    || (!upTo && /\bup\b/i.test(text))
  const upper = upTo || /\b(under|below|most|maximum|max|lte|less)\b/i.test(text)
  if (lower && !upper) return { lower: numbers[0] }
  if (upper && !lower) return { upper: numbers[0] }
  return { exact: numbers[0] }
}

// Dimension identity is not unit identity: 2 GB cannot prove 2 TB. Keep
// explicit units (including aliases) instead of guessing conversions or units
// omitted by a numeric URL facet. Multiple units need richer parsed evidence.
const NUMERIC_UNITS: Array<[RegExp, string]> = [
  [/^(tb|terabytes?)$/, 'tb'], [/^(gb|gigabytes?)$/, 'gb'], [/^(mb|megabytes?)$/, 'mb'],
  [/^(tib|tebibytes?)$/, 'tib'], [/^(gib|gibibytes?)$/, 'gib'], [/^(mib|mebibytes?)$/, 'mib'],
  [/^(inch|inches)$/, 'in'], [/^(cm|centimeters?|centimetres?)$/, 'cm'], [/^(mm|millimeters?|millimetres?)$/, 'mm'],
  [/^(ft|feet|foot)$/, 'ft'], [/^(mi|miles?)$/, 'mi'], [/^(km|kilometers?|kilometres?)$/, 'km'],
  [/^(hz|hertz)$/, 'hz'], [/^(khz|kilohertz)$/, 'khz'], [/^(mhz|megahertz)$/, 'mhz'], [/^(ghz|gigahertz)$/, 'ghz'],
  [/^(hours?|hr|hrs)$/, 'hour'], [/^(minutes?|mins)$/, 'minute'], [/^(seconds?|secs)$/, 'second'],
  [/^(usd|dollars?|\$)$/, 'usd'], [/^(eur|euros?|€)$/, 'eur'], [/^(gbp|£)$/, 'gbp'],
]
const CURRENCY_UNITS = new Set(['usd', 'eur', 'gbp'])
function numericUnits(text: string): Set<string> {
  const units = new Set<string>()
  // Bound-facet keys are already word-separated by splitBoundEvidence. Keep
  // mixed-case unit names intact here: camel splitting would turn TiB into Ti B.
  const words = text.toLowerCase().match(/[a-z]+|[$€£]/g) ?? []
  for (const word of words) for (const [pattern, unit] of NUMERIC_UNITS) if (pattern.test(word)) units.add(unit)
  // These abbreviations are also common words/bound names. Only interpret
  // them as units immediately after a number (not "min capacity"/"in stock").
  if (/\d\s*(?:in\b|["″])/i.test(text)) units.add('in')
  if (/\d\s*min\b/i.test(text)) units.add('minute')
  return units
}
function sameNumericUnits(constraint: string, label: string, price: boolean): boolean {
  const wanted = [...numericUnits(constraint)], actual = [...numericUnits(label)]
  if (wanted.length > 1 || actual.length > 1) return false
  if (wanted[0] === actual[0]) return true
  // Existing price facets often carry currency only in the request or chip.
  // Preserve that contract, while rejecting two explicitly different currencies.
  return price && (!wanted.length || !actual.length) && CURRENCY_UNITS.has(wanted[0] ?? actual[0])
}

function sameNumericBounds(constraint: string, label: string, price: boolean): boolean {
  const wanted = numericBounds(constraint), actual = numericBounds(label)
  if (!wanted || !actual || !sameNumericUnits(constraint, label, price)) return false
  return wanted.exact === actual.exact && wanted.upper === actual.upper
    && (wanted.lower === actual.lower || (price && wanted.lower === undefined && wanted.upper !== undefined && actual.lower === '0'))
}

function sortMeaning(value: string): { field: string; direction: string } | undefined {
  const text = value.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/[-_]+/g, ' ')
  const field = /\b(rating|rated|ratings|stars?)\b/.test(text) ? 'rating'
    : /\b(price|cost|cheapest|expensive)\b/.test(text) ? 'price'
    : /\b(date|newest|latest|oldest|recent)\b/.test(text) ? 'date'
    : /\b(popular|popularity)\b/.test(text) ? 'popularity'
    : /\b(relevance|relevant)\b/.test(text) ? 'relevance' : undefined
  const ascending = /\b(asc|ascending|cheapest|lowest|oldest)\b|low to high/.test(text)
  const descending = /\b(desc|descending|highest|newest|latest|recent|expensive|popular)\b|high to low/.test(text)
  const direction = ascending && !descending ? 'asc' : descending && !ascending ? 'desc'
    : field === 'relevance' ? 'default' : undefined
  return field && direction ? { field, direction } : undefined
}

function matchesSort(constraint: string, label: string): boolean {
  const wanted = sortMeaning(constraint), actual = sortMeaning(label)
  return Boolean(wanted && actual && wanted.field === actual.field && wanted.direction === actual.direction)
}

// A range can be encoded in separate query keys. Join only bounds belonging
// to the same named facet; matching numbers from unrelated facets prove nothing.
function splitBoundEvidence(constraint: string, params: NonNullable<PageFactsLike['urlParams']>): ConstraintEvidence | undefined {
  const wanted = constraintNumbers(constraint)
  if (!wanted.length) return
  const tokens = contentTokens(constraint)
  const dims = dimensionsOf(tokens)
  const groups = new Map<string, Array<{ bound: 'min' | 'max'; value: string; key: string }>>()
  for (const { key, value } of params) {
    const normalized = key.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
    const parts = /^(min|max|minimum|maximum|from|to|gte|lte) (.+)$/.exec(normalized)
    const suffix = /^(.+) (min|max|minimum|maximum|from|to|gte|lte)$/.exec(normalized)
    if ((!parts && !suffix) || !/^\d+(?:\.\d+)?$/.test(value.trim())) continue
    const facet = parts ? parts[2] : (suffix?.[1] ?? '')
    const direction = parts ? parts[1] : (suffix?.[2] ?? '')
    const facetTokens = contentTokens(facet)
    if (![...dimensionsOf(facetTokens)].some((dim) => dims.has(dim)) && !overlap(tokens.filter(t => !/^\d/.test(t)), new Set(facetTokens))) continue
    const entries = groups.get(facet) ?? []
    entries.push({ bound: /^(min|minimum|from|gte)$/.test(direction) ? 'min' : 'max', value: String(Number(value)), key })
    groups.set(facet, entries)
  }
  let exact: ConstraintEvidence | undefined
  for (const [facet, entries] of groups) {
    const lower = entries.filter(e => e.bound === 'min')
    const upper = entries.filter(e => e.bound === 'max')
    const lowerWanted = /\b(over|above|least|minimum|min)\b/i.test(constraint) || /\b(and|or) (more|up)\b/i.test(constraint)
    const upperWanted = /\b(under|below|most|maximum|max|less)\b/i.test(constraint)
    // Only price has a known nonnegative domain here. An arbitrary lower
    // bound (or a finite upper bound on an 'at least' request) is not neutral.
    const neutralLower = lower.length === 1 && lower[0].value === '0'
      && dimensionsOf(contentTokens(facet)).has('price')
    const matches = wanted.length === 2
      ? lower.length === 1 && upper.length === 1 && lower[0].value === wanted[0] && upper[0].value === wanted[1] && Number(wanted[0]) <= Number(wanted[1])
      : wanted.length === 1 && (lowerWanted && !upperWanted
        ? lower.length === 1 && !upper.length && lower[0].value === wanted[0]
        : upperWanted && !lowerWanted && upper.length === 1 && (!lower.length || neutralLower) && upper[0].value === wanted[0])
    const via = `url ${entries.map(e => `${e.key}=${e.value}`).join('&')}`
    if (!matches || !sameNumericUnits(constraint, facet, dims.has('price'))) return { kind: 'approximate', via: `${via} does not match requested bounds or units` }
    exact = { kind: 'filter', via }
  }
  return exact
}

function classifyCurrentEvidence(constraint: string, facts: PageFactsLike | null | undefined): ConstraintEvidence {
  if (!facts) return { kind: 'unobserved' }
  const tokens = contentTokens(constraint)
  if (!tokens.length) return { kind: 'unobserved' }
  // 'At most $40' is a numeric bound, not an ordering request.
  const sorting = constraintNumbers(constraint).length === 0 && isSortConstraint(tokens)
  const applied = facts.appliedFilters ?? []
  const params = facts.urlParams ?? []
  // Exact ranges first: when the constraint carries numbers and an applied
  // filter in the same dimension carries different numbers, the agent picked a
  // preset bucket ("$0–$40" for "under $20", "12TB and more" for "over 2TB",
  // "40 inches or more" for "33–49 inch"). That is approximate, not a match,
  // even though the label shares the dimension word.
  const wanted = constraintNumbers(constraint)
  const dims = dimensionsOf(tokens)
  const wordOnly = tokens.filter((token) => !/^\d/.test(token))
  const approximateAgainst = (label: string): boolean => {
    if (!wanted.length) return false
    const labelTokens = contentTokens(stripFacetCount(label).replace(/(\d{1,2}):(\d{2})/g, '$1'))
    const labelNumbers = numbersOf(labelTokens)
    if (!labelNumbers.length) return false
    const labelDims = dimensionsOf(labelTokens)
    const sameDimension = [...dims].some((dim) => labelDims.has(dim)) || overlap(wordOnly, new Set(labelTokens)) > 0
    if (!sameDimension) return false
    return !sameNumericBounds(constraint, stripFacetCount(label), dims.has('price'))
  }
  for (const entry of applied) {
    if (sorting) {
      if (matchesSort(constraint, entry.label)) return { kind: 'filter', via: `applied filter "${entry.label}"` }
      continue
    }
    if (approximateAgainst(entry.label)) return { kind: 'approximate', via: `applied "${entry.label}" does not match ${wanted.join('–')}` }
    if (matches(tokens, entry.label) && (!wanted.length || sameNumericUnits(constraint, entry.label, dims.has('price')))) return { kind: 'filter', via: `applied filter "${entry.label}"` }
  }
  const bounds = sorting ? undefined : splitBoundEvidence(constraint, params)
  if (bounds) return bounds
  for (const param of params) {
    if (SEARCH_PARAM.test(param.key)) continue
    const text = `${param.key} ${param.value}`
    if (sorting) {
      if (SORT_PARAM.test(param.key) && matchesSort(constraint, text)) return { kind: 'filter', via: `url ${param.key}=${param.value}` }
      continue
    }
    if (SORT_PARAM.test(param.key)) continue
    if (approximateAgainst(text)) return { kind: 'approximate', via: `url ${param.key}=${param.value} does not match ${wanted.join('–')}` }
    if (matches(tokens, text) && (!wanted.length || sameNumericUnits(constraint, text, dims.has('price')))) return { kind: 'filter', via: `url ${param.key}=${param.value}` }
  }
  const searchTokens = tokenSet([
    ...(facts.searchQuery ?? []).map((entry) => entry.value),
    ...params.filter((param) => SEARCH_PARAM.test(param.key)).map((param) => param.value),
  ])
  const inSearch = searchTokens.size > 0 && overlap(tokens, searchTokens) > 0
  for (const facet of facts.availableFilters ?? []) {
    if (matches(tokens, facet.label)) return { kind: 'filter-available', via: `unapplied filter "${facet.label}"` }
  }
  const text = constraint.toLowerCase()
  for (const [constraintRx, facetRx] of FACET_SYNONYMS) {
    if (!constraintRx.test(text)) continue
    const facet = (facts.availableFilters ?? []).find((entry) => facetRx.test(entry.label))
    if (facet) return { kind: 'filter-available', via: `unapplied facet "${facet.label}"` }
  }
  if (inSearch) return { kind: 'search-only', via: 'search query' }
  return { kind: 'unobserved' }
}

export function classifyConstraintEvidence(constraint: string, facts: PageFactsLike | null | undefined): ConstraintEvidence {
  const evidence = classifyCurrentEvidence(constraint, facts)
  if (!facts) return evidence
  try {
    const url = new URL(facts.url ?? '')
    if (url.origin !== 'null') evidence.scope = `${url.origin}${url.pathname}${url.hash.split('?')[0]}`
  } catch { /* Without a known page, absence cannot be treated as navigation. */ }
  evidence.filterPage = Boolean(facts.appliedFilters?.length || facts.availableFilters?.length || facts.searchQuery?.length
    || facts.urlParams?.some(param => SEARCH_PARAM.test(param.key)))
  return evidence
}

/** Contradictions replace prior proof. A different detail/cart page can retain
 * explicitly historical proof, but returning to the filter page rechecks it. */
function scopeOrigin(scope: string): string | undefined {
  try {
    const origin = new URL(scope).origin
    return origin === 'null' ? undefined : origin
  } catch { return undefined }
}

export function mergeEvidence(previous: ConstraintEvidence | undefined, next: ConstraintEvidence): ConstraintEvidence {
  if (previous?.kind === 'filter' && next.kind === 'unobserved' && !next.filterPage
    && previous.scope && next.scope && previous.scope !== next.scope
    && scopeOrigin(previous.scope) && scopeOrigin(previous.scope) === scopeOrigin(next.scope)) return { ...previous, historical: true }
  if (next.kind === 'unobserved' && (previous?.kind === 'filter' || previous?.invalidated)) {
    return { ...next, invalidated: true, via: 'previously applied filter is no longer observed' }
  }
  return next
}
