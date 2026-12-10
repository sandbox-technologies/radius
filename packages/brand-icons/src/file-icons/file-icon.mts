import { extensions, filenames, paths, prefixes } from './file-icon-catalog.generated.mjs'

export type FileIconTheme = 'light' | 'dark'
export type FileIconDescriptor = { glyph: string; tone: string; badge: string | null }

const namePrefixes = Object.keys(prefixes).sort((a, b) => b.length - a.length || a.localeCompare(b))
const own = (map: Readonly<Record<string, string>>, key: string) => Object.hasOwn(map, key) ? map[key] : undefined

function descriptor(value: string): FileIconDescriptor {
  const [symbol, tone = 'grey'] = value.split('|')
  return { glyph: symbol.startsWith('@') ? 'default' : symbol, tone,
    badge: symbol.startsWith('@') ? symbol.slice(1) : null }
}

/** Identical precedence to the native picker; names only, never filesystem I/O. */
export function resolveFileIcon(path: string): FileIconDescriptor {
  const name = path.split(/[\\/]/).pop()?.toLowerCase() ?? ''
  const exact = own(filenames, name)
  if (exact) return descriptor(exact)
  const prefix = namePrefixes.find(key => name === key || name.startsWith(`${key}.`))
  if (prefix) return descriptor(prefixes[prefix])
  const components = name.split('.')
  for (let index = 1; index < components.length; index++) {
    const match = own(extensions, components.slice(index).join('.'))
    if (match) return descriptor(match)
  }
  const suffix = components.length > 1 ? components.at(-1) ?? '' : ''
  const badge = [...suffix].filter(letter => /[\p{L}\p{N}]/u.test(letter)).slice(0, 3).join('').toUpperCase()
  return descriptor(badge ? `@${badge}|blue` : 'default|grey')
}

// Match RadiusNativeFileIconView's accessible Seti hue families and tile endpoints.
const palette: Readonly<Record<string, readonly [string, string]>> = {
  blue: ['#17688B', '#77BBDF'], green: ['#3B731D', '#A4D270'], orange: ['#AD490F', '#F5B274'],
  pink: ['#AD2F68', '#EEA0C4'], purple: ['#7547A3', '#C3A4ED'], red: ['#AA2E40', '#EE919C'],
  yellow: ['#806400', '#E7CD69'], 'seti-primary': ['#17688B', '#77BBDF'],
}
const escape = (text: string) => text.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char] ?? char)

export function createFileIconSvg(icon: FileIconDescriptor, theme: FileIconTheme = 'light'): string {
  const dark = theme === 'dark'
  const color = (Object.hasOwn(palette, icon.tone) ? palette[icon.tone] : ['#58626C', '#C3C8D1'])[dark ? 1 : 0]
  const path = own(paths, icon.glyph) ?? paths.default
  // Favicon-sized optical master: 18-unit ink in a 24-unit canvas leaves
  // 3 units of balanced padding (12pt ink at 16pt, 13.5pt at 18pt). Keep the
  // picker's normalized outlines and hues, but no tiny offset glyph shadow.
  // Outlines are y-up; scale about their center and flip once for SVG.
  const ink = icon.badge
    ? `<text x="12" y="15" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="9" font-weight="700" textLength="${Math.min(18, [...icon.badge].length * 5.4)}" lengthAdjust="spacingAndGlyphs">${escape(icon.badge)}</text>`
    : `<path d="${path}" transform="translate(3 21) scale(1.125 -1.125)"/>`
  const plate = 'x="0.5" y="0.5" width="23" height="23" rx="5"'
  // Electron's native NSImage host can omit SVG paint-server fills. The
  // opaque base and simple edge highlights must stand on their own; the
  // gradient adds depth where supported, never supplies the contrast floor.
  return `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 24 24" data-radius-file-favicon="true" data-radius-file-icon="${escape(`${icon.badge ? '@' + icon.badge : icon.glyph}|${icon.tone}`)}">
<defs><linearGradient id="tile" x1="0" y1="0" x2="0" y2="1"><stop stop-color="${dark ? '#41444D' : '#FAFBFC'}"/><stop offset="1" stop-color="${dark ? '#30323A' : '#E9EBEE'}"/></linearGradient></defs>
<rect ${plate} data-radius-file-solid="plate" fill="${dark ? '#383B43' : '#F1F3F5'}"/>
<rect ${plate} fill="url(#tile)" stroke="${dark ? '#FFFFFF' : '#000000'}" stroke-opacity="0.12" stroke-width="0.5"/>
<path d="M5.5 1h13" stroke="#FFFFFF" stroke-opacity="${dark ? '0.22' : '0.8'}" stroke-width="0.5" stroke-linecap="round"/>
<path d="M5.5 23h13" stroke="#000000" stroke-opacity="${dark ? '0.28' : '0.16'}" stroke-width="0.5" stroke-linecap="round"/>
<g fill="${color}">${ink}</g></svg>`
}

// Cache by artwork identity, not absolute project/file paths. Bound unknown
// extension badges too, so restored tab metadata cannot grow this indefinitely.
const images = new Map<string, string>()
function dataUri(icon: FileIconDescriptor, theme: FileIconTheme): string {
  const key = JSON.stringify([icon.glyph, icon.tone, icon.badge, theme])
  const cached = images.get(key)
  if (cached) return cached
  const source = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(createFileIconSvg(icon, theme))}`
  const oldest = images.keys().next().value
  if (images.size >= 512 && oldest !== undefined) images.delete(oldest)
  images.set(key, source)
  return source
}

export function fileIconDataUri(path: string, theme: FileIconTheme = 'light'): string {
  return dataUri(resolveFileIcon(path), theme)
}

/** Keep in-page file navigation, but never let an old font PNG replace the plate. */
export function themedFileIconDataUri(source: string, theme: FileIconTheme): string | null {
  if (!source.startsWith('data:image/svg+xml') || source.length > 200_000) return null
  try {
    const value = decodeURIComponent(source.slice(source.indexOf(',') + 1))
      .match(/data-radius-file-icon="([^"&<>]+)"/)?.[1]
    if (!value) return null
    const icon = descriptor(value)
    if (!own(paths, icon.glyph) || (icon.badge && !/^[\p{L}\p{N}]{1,6}$/u.test(icon.badge))) return null
    return dataUri(icon, theme)
  } catch { return null }
}
