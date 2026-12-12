/** Creates inspectable synthetic inputs, never imports them or launches a browser. */
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { corpusRoot, manifest, verifyCorpus } from './import-corpus'
import { makeYabArc, makeYabChromium, makeYabDia, makeYabFirefox, makeYabSafari } from './yab-import-generator'

const args = process.argv.slice(2)
if (args.length && (args.length !== 2 || args[0] !== '--out')) {
  throw new Error('Usage: pnpm fixtures:import [--out /new/directory]. Existing directories are never overwritten. Default: new OS temporary directory.')
}
verifyCorpus()
const root = args.length ? resolve(args[1]) : mkdtempSync(join(tmpdir(), 'radius-import-inputs-'))
if (args.length) mkdirSync(root, { mode: 0o700 }) // Atomic exclusive directory creation; no deletion/replacement.
const ardia = join(root, 'ardia')
cpSync(join(corpusRoot, 'ardia/packages/import/fixtures'), ardia, { recursive: true })
const yab = join(root, 'yab')
const paths = {
  ardiaHome: join(ardia, 'home'),
  ardiaSafariExport: join(ardia, 'safari/Safari Export.zip'),
  yabArcCustomProfile: makeYabArc(join(yab, 'arc-custom'), 'Profile 1'),
  yabArcDefaultProfile: makeYabArc(join(yab, 'arc-default'), 'Default'),
  yabChromeProfile: makeYabChromium(yab, 'Chrome'),
  yabBraveProfile: makeYabChromium(yab, 'Brave'),
  yabFirefoxProfile: makeYabFirefox(yab),
  yabSafariExport: makeYabSafari(yab),
  yabSafariInvalidExport: makeYabSafari(yab, true),
  yabDiaUserData: makeYabDia(yab),
}
const report = { syntheticOnly: true, sourceRevisions: Object.fromEntries(Object.entries(manifest.sources).map(([name, source]) => [name, source.revision])), paths,
  warning: 'Invented test data only. Contains deliberately malformed/unsupported cases. Not complete launchable browser profiles or evidence of lossless migration.' }
writeFileSync(join(root, 'fixture-inputs.json'), `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' })
console.log(JSON.stringify({ root, ...report }, null, 2))
