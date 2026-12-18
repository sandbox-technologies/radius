/** A stable message identity and its pixel offset, not an absolute scrollTop. */
type Anchor = { key: string; offsetTop: number }
export type ChatReadingPosition = { kind: 'bottom' } | ({ kind: 'turn'; part?: Anchor } & Anchor)

function readAnchor(value: unknown): Anchor | null {
  if (!value || typeof value !== 'object' || !('key' in value) || !('offsetTop' in value)
    || typeof value.key !== 'string' || !value.key || value.key.length > 2048
    || typeof value.offsetTop !== 'number' || !Number.isFinite(value.offsetTop)
    || Math.abs(value.offsetTop) > 10_000_000) return null
  return { key: value.key, offsetTop: value.offsetTop }
}

export function normalizeChatReadingPosition(value: unknown): ChatReadingPosition | null {
  if (!value || typeof value !== 'object' || !('kind' in value)) return null
  if (value.kind === 'bottom') return { kind: 'bottom' }
  if (value.kind !== 'turn') return null
  const turn = readAnchor(value)
  if (!turn) return null
  const part = 'part' in value && readAnchor(value.part)
  return { kind: 'turn', ...turn, ...(part ? { part } : {}) }
}
