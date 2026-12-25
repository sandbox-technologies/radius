/**
 * Feature flag surface for the tab-context pipeline. Mirrors Dia's flag
 * naming so the failure-signature table in the iteration skill stays
 * portable across forks.
 *
 * Defaults: generic extraction, the site extractors, cache and prefetch
 * are on.
 */

export interface TabContextFeatureFlags {
  'tab-context-generic': boolean
  'tab-context-notion': boolean
  'tab-context-github': boolean
  'tab-context-reddit': boolean
  'tab-context-linkedin': boolean
  'tab-context-google-serp': boolean
  'tab-context-cache': boolean
  'tab-context-prefetch': boolean
}

const DEFAULTS: TabContextFeatureFlags = {
  'tab-context-generic': true,
  // Phase 2 site extractors — battle-tested, default on.
  'tab-context-notion': true,
  'tab-context-github': true,
  'tab-context-reddit': true,
  'tab-context-linkedin': true,
  'tab-context-google-serp': true,
  'tab-context-cache': true,
  'tab-context-prefetch': true,
}

let current: TabContextFeatureFlags = { ...DEFAULTS }

export function getTabContextFlag<K extends keyof TabContextFeatureFlags>(
  key: K,
): TabContextFeatureFlags[K] {
  return current[key]
}

export function setTabContextFlag<K extends keyof TabContextFeatureFlags>(
  key: K,
  value: TabContextFeatureFlags[K],
): void {
  current = { ...current, [key]: value }
}

export function resetTabContextFlags(): void {
  current = { ...DEFAULTS }
}
