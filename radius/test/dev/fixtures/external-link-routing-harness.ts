import assert from 'node:assert/strict'
import vm from 'node:vm'
import ts from 'typescript'
import { spaceForInitialBrowserWindow } from '../../../src/main/features/profiles/window-manager/profile-space-selection.ts'
import { resolveInternalPageAlias } from '../../../src/shared/internal-pages/urls.ts'

/** Run the actual main-process routing functions against controlled boundaries. */
export function loadExternalLinkRouting(context: Record<string, unknown>, source: string) {
  const tree = ts.createSourceFile('index.ts', source, ts.ScriptTarget.Latest, true)
  const names = ['resolveProfileId', 'resolveExternalLinkProfileId', 'isExternalLinkWindow',
    'lastActiveExternalLinkWindow', 'openProfileWindow', 'profileNavigationWindow', 'openUrlInProfile', 'sendOpenUrlInTab']
  const declarations = tree.statements.filter(statement => ts.isFunctionDeclaration(statement)
    && names.includes(statement.name?.text ?? '')) as ts.FunctionDeclaration[]
  // The optional selector allows the same native fixture to exercise the
  // pre-fix source as a negative control.
  assert(declarations.length >= 4)
  const code = ts.transpileModule(declarations.map(node => node.getText(tree)).join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText
  return vm.runInNewContext(`${code}\n({${declarations.map(node => node.name!.text).join(',')}})`,
    { spaceForInitialBrowserWindow, resolveInternalPageAlias,
      browserWindowRuntimes: new Map(), ...context })
}
