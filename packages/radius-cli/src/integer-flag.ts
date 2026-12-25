import { RadiusCliError } from './client.js'

/** The largest delay setTimeout accepts. Larger values fire after about 1 ms. */
export const MAX_TIMEOUT_MS = 2_147_483_647

/** Read a whole-number flag value written in plain decimal digits. `Number()`
 * alone lets `30s` through as NaN and `1e3`, `0x10` or ` 5` through as other
 * numbers; NaN then reaches the app as JSON null and is silently ignored. */
export function parseIntegerFlag(flag: string, value: string, range: { min: number; max?: number }): number {
  const max = range.max ?? Number.MAX_SAFE_INTEGER
  const parsed = /^\d+$/.test(value) ? Number(value) : Number.NaN
  if (!Number.isSafeInteger(parsed) || parsed < range.min || parsed > max) {
    throw new RadiusCliError('INVALID_REQUEST', range.max === undefined
      ? `${flag} must be a whole number of at least ${range.min}`
      : `${flag} must be a whole number from ${range.min} to ${range.max}`)
  }
  return parsed
}
