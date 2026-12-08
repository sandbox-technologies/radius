import { readFileSync, realpathSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import ts from 'typescript'

/** Breadth-first runtime edges only. Type imports do not execute; dynamic
 * imports are demand edges, not boot edges. Each result retains its shortest
 * source path so a forbidden dependency points to the actual importer. */
export function runtimeImportGraph(entry, configPath) {
  const root = dirname(resolve(configPath))
  const config = ts.readConfigFile(resolve(configPath), ts.sys.readFile)
  if (config.error) throw Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'))
  const options = ts.parseJsonConfigFileContent(config.config, ts.sys, root).options
  const queue = [[resolve(entry)]], files = new Map(), external = new Map()
  for (let index = 0; index < queue.length; index++) {
    const chain = queue[index], file = chain.at(-1)
    if (files.has(file)) continue
    files.set(file, chain)
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
    for (const node of source.statements) {
      if (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) continue
      if (!node.moduleSpecifier || !ts.isStringLiteral(node.moduleSpecifier)) continue
      if (node.isTypeOnly || node.importClause?.isTypeOnly) continue
      const bindings = node.importClause?.namedBindings ?? node.exportClause
      if (bindings && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings))
        && bindings.elements.length > 0 && !node.importClause?.name && bindings.elements.every(item => item.isTypeOnly)) continue
      const specifier = node.moduleSpecifier.text
      const resolved = ts.resolveModuleName(specifier, file, options, ts.sys).resolvedModule
      const target = resolved && realpathSync(resolved.resolvedFileName)
      if (target && !target.includes('/node_modules/') && /\.[mc]?tsx?$/.test(target) && !target.endsWith('.d.ts')) {
        queue.push([...chain, target])
      } else if (!external.has(specifier)) external.set(specifier, chain)
    }
  }
  return { files, external, format: chain => chain.map(file => relative(root, file)).join(' -> ') }
}
