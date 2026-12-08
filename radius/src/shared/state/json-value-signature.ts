/** Compare JSON values, not insertion order. Native dictionaries may emit keys
 * in sorted order while TypeScript constructs the same object in another order.
 * Array order and normal JSON omission/toJSON semantics remain significant. */
export function jsonValueSignature(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0))
    : item) ?? ''
}
