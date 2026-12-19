// Local provenance only; never persist an extra copy of a tool's text or link
// new payloads to old ones. Tokens have no back-reference to either payload.
const appends = new WeakMap<object, { token: symbol; previous?: symbol; suffix: string }>()

export function appendedPayload<T extends object>(prior: object, next: T, suffix: string): T {
  appends.set(next, { token: Symbol(), previous: appends.get(prior)?.token, suffix })
  return next
}

export function appendedSuffix(prior: unknown, next: unknown): string | undefined {
  if (!prior || !next || typeof prior !== 'object' || typeof next !== 'object') return undefined
  if (prior === next) return ''
  const current = appends.get(next)
  return current?.previous && current.previous === appends.get(prior)?.token ? current.suffix : undefined
}
