// Deterministic, offline generation. Run from any directory with repository dependencies installed.
// Seti MIT artwork/mapping: jesseweed/seti-ui@2d6c5e68b4ded73c92dac291845ee44e1182d511.
// The existing WOFF is byte-identical to VS Code@038fc2b33ba70491390813f5c2facf13c33c4ab9.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const directory = dirname(fileURLToPath(import.meta.url))
const root = resolve(directory, '../../..')
const fontBytes = readFileSync(join(root, 'packages/chat-ui/src/styles/assets/seti.woff'))
assert.equal(createHash('sha256').update(fontBytes).digest('hex'),
  'b127762058f89b37b08d76185e3b0558f5c28859e39a3840a27cb28b9739d6e2', 'Review mapping when updating Seti')

function loadFontkitCreate() {
  const radiusRequire = createRequire(join(root, 'radius/package.json'))
  try {
    const mod = radiusRequire('fontkit')
    return mod.create ?? mod.default ?? mod
  } catch {
    const websitePkg = join(root, 'website/package.json')
    if (existsSync(websitePkg)) {
      const websiteRequire = createRequire(websitePkg)
      return websiteRequire(join(dirname(websiteRequire.resolve('next/package.json')),
        'dist/compiled/@next/font/dist/fontkit/index.js')).default
    }
    throw new Error('Regenerating native file icons requires `fontkit` installed (e.g. `pnpm --dir radius add -D fontkit`).')
  }
}
const createFont = loadFontkitCreate()
const font = createFont(fontBytes)
const glyphs = new Map(font.characterSet.map(code => {
  const glyph = font.glyphForCodePoint(code)
  return [glyph.name, glyph]
}))
const extensions = {}, filenames = {}, prefixes = {}
const mapping = readFileSync(join(directory, 'seti-mapping.less'), 'utf8')
const nameSection = mapping.indexOf('//  NAME BASED ICONS')
for (const match of mapping.matchAll(/\.icon-(set|partial)\(['"]([^'"]+)['"],\s*['"]([^'"]+)['"],\s*@([\w-]+)\)/g)) {
  const [, kind, selector, glyph, tone] = match
  const key = selector.toLowerCase()
  // These three historical Seti entries have no outline in the bundled font.
  // A truthful language badge is preferable to substituting another language's logo.
  const symbol = glyphs.has(glyph) ? glyph : ({ coffee: '@COF', less: '@LES', html_erb: '@ERB' })[glyph]
  assert.ok(symbol, `Missing glyph: ${glyph}`)
  const value = `${symbol}|${tone}`
  if (match.index < nameSection && key.startsWith('.')) extensions[key.slice(1)] = value
  else if (kind === 'partial') prefixes[key] = value
  else filenames[key] = value
}
// Formats introduced since the pinned mapping, plus common platform/media aliases.
for (const [keys, glyph, tone] of [
  ['mts cts', 'typescript', 'blue'], ['mjs cjs', 'javascript', 'yellow'],
  ['jsonc jsonl ndjson ipynb', 'json', 'yellow'], ['toml ini properties env', 'config', 'grey'],
  ['zig zon', 'zig', 'orange'], ['wasm', 'wasm', 'purple'], ['wat', 'wat', 'purple'],
  ['heic heif avif ico icns tiff tif bmp', 'image', 'purple'],
  ['m4a aac aiff opus mid midi', 'audio', 'purple'], ['mkv m4v', 'video', 'pink'],
  ['tar.gz tar.bz2 tar.xz tgz bz2 xz zst 7z rar gz', 'zip', 'orange'],
  ['woff2 woff ttf otf eot', 'font', 'red'], ['sqlite sqlite3 db', 'db', 'pink'],
  ['txt text log', 'default', 'grey'], ['mdx', 'markdown', 'blue'],
]) for (const key of keys.split(' ')) extensions[key] ??= `${glyph}|${tone}`
Object.assign(filenames, {
  'readme.md': 'markdown|blue', 'readme.mdx': 'markdown|blue',
  '.editorconfig': 'editorconfig|grey', '.gitignore': 'git|orange', '.gitattributes': 'git|orange',
  'package.json': 'npm|red', 'package-lock.json': 'npm|red', 'pnpm-lock.yaml': 'lock|orange',
  'cargo.toml': 'rust|orange', 'cargo.lock': 'lock|orange', 'go.mod': 'go|blue', 'go.sum': 'go|blue',
  'pyproject.toml': 'python|blue', 'requirements.txt': 'python|blue', 'gemfile': 'ruby|red',
  'tsconfig.json': 'tsconfig|blue', 'jsconfig.json': 'javascript|yellow', 'config.toml': 'config|grey',
})
Object.assign(prefixes, { '.env': 'config|green', 'tsconfig': 'tsconfig|blue',
  'vite.config': 'vite|purple', 'eslint.config': 'eslint|purple' })

const paths = {}
const operations = { moveTo: 'M', lineTo: 'L', quadraticCurveTo: 'Q', bezierCurveTo: 'C', closePath: 'Z' }
for (const [name, glyph] of glyphs) {
  const { minX, minY, maxX, maxY } = glyph.bbox
  if (!(maxX > minX && maxY > minY)) continue
  // Fit actual outline ink, not the font's em/advance. Every glyph is centered
  // in the same 16pt square and retains its aspect ratio, to 0.0001pt precision.
  const scale = 16 / Math.max(maxX - minX, maxY - minY)
  const center = [(minX + maxX) / 2, (minY + maxY) / 2]
  paths[name] = glyph.path.commands.map(({ command, args }) => {
    assert.ok(operations[command], command)
    return operations[command] + args.map((v, i) => {
      assert.ok(Number.isFinite(v))
      return Number(((v - center[i % 2]) * scale + 8).toFixed(4))
    }).join(',')
  }).join(' ')
}
for (const value of [...Object.values(extensions), ...Object.values(filenames), ...Object.values(prefixes)]) {
  const glyph = value.split('|')[0]
  assert.ok(glyph.startsWith('@') || paths[glyph], glyph)
}
const dictionary = value => Object.entries(value).sort(([a], [b]) => a.localeCompare(b, 'en'))
  .map(([k, v]) => `    ${JSON.stringify(k)}: ${JSON.stringify(v)},`).join('\n')
const source = `// Generated by radius/scripts/file-icons/generate-native-file-icons.mjs. Do not edit.\n// Seti (MIT), copyright 2014 Jesse Weed; see resources/licenses/seti.txt.\n// Mapping revision: 2d6c5e68b4ded73c92dac291845ee44e1182d511.\n\nenum RadiusNativeFileIconCatalog {\n${Object.entries({ extensions, filenames, prefixes, paths }).map(([name, value]) => `  static let ${name}: [String: String] = [\n${dictionary(value)}\n  ]`).join('\n')}\n}\n`
const destination = join(root, 'radius/native/macos-native-browser-shell/src/swift/Sources/RadiusNativeTabs/RadiusNativeFileIconCatalog.generated.swift')
function output(path, content) {
  if (process.argv.includes('--check')) assert.equal(readFileSync(path, 'utf8'), content, path)
  else { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content) }
}
output(destination, source)
// The picker and tab favicons must resolve the exact same filenames and ink.
// Ship paths, not a runtime font dependency or a second hand-maintained map.
const header = '// Generated by radius/scripts/file-icons/generate-native-file-icons.mjs. Do not edit.\n// Seti (MIT), copyright 2014 Jesse Weed; see resources/licenses/seti.txt.\n'
output(join(root, 'packages/brand-icons/src/file-icons/file-icon-catalog.generated.mts'), header + '\n' +
  Object.entries({ extensions, filenames, prefixes, paths }).map(([name, value]) =>
    `export const ${name}: Readonly<Record<string, string>> = ${JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b, 'en'))), null, 2)}\n`).join('\n'))
const folders = Object.fromEntries(['closed', 'open'].map(state => [state,
  readFileSync(join(root, `radius/src/shared/icons/project-folder-${state}.svg`), 'utf8').trim()]))
output(join(root, 'packages/brand-icons/src/file-icons/project-folder.generated.mts'),
  '// Generated from project-folder-{closed,open}.svg. Do not edit.\n' +
  `export const projectFolderArtwork = ${JSON.stringify(folders, null, 2)} as const\n`)
output(join(root, 'radius/native/macos-native-browser-shell/src/swift/Sources/RadiusNativeTabs/RadiusNativeProjectFolderArtwork.generated.swift'),
  '// Generated from radius/src/shared/icons/project-folder-{closed,open}.svg. Do not edit.\n' +
  `enum RadiusNativeProjectFolderArtwork {\n${Object.entries(folders).map(([state, svg]) => `  static let ${state} = #"""\n${svg}\n"""#`).join('\n')}\n}\n`)
console.log(JSON.stringify({ extensions: Object.keys(extensions).length, filenames: Object.keys(filenames).length,
  prefixes: Object.keys(prefixes).length, outlines: Object.keys(paths).length, bytes: Buffer.byteLength(source) }))
