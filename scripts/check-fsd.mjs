// The editor uses the same relative module paths in Vite and Node's TypeScript tests.
import { globSync, readFileSync } from 'node:fs'
import { posix, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const layers = ['app', 'pages', 'widgets', 'features', 'entities', 'shared']

function owner(file) {
  const [layer, slice] = file.split('/')
  return layer === 'app' ? layer : `${layer}/${slice}`
}

function boundary(from, to) {
  const [layer, slice] = from.split('/')
  const target = to.split('/')[0]
  const entry = owner(to) + '/index.ts'
  if (owner(from) === owner(to)) {
    if (to === entry || to.startsWith(owner(to) + '/@x/'))
      return 'Use a direct internal import instead of your own public API'
    return
  }
  if (layer === target && layer !== 'shared') {
    if (layer === 'entities' && to === `${owner(to)}/@x/${slice}.ts`) return
    return 'Cross-slice import on the same layer'
  }
  if (layers.indexOf(layer) > layers.indexOf(target)) return 'Import from a higher layer'
  if (to !== entry) return `Import through ${entry}`
}

// Type dependencies still respect slice boundaries. Only eager imports participate in cycles.
function dependencies(source, visit) {
  function walk(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const clause = ts.isImportDeclaration(node) ? node.importClause : node
      const names = clause?.namedBindings ?? clause?.exportClause
      const typeOnly =
        clause?.isTypeOnly ||
        (!clause?.name && names?.elements?.length && names.elements.every((e) => e.isTypeOnly))
      if (node.moduleSpecifier) visit(node.moduleSpecifier, !typeOnly)
    } else if (ts.isImportTypeNode(node)) {
      visit(node.argument.literal ?? node.argument, false)
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      visit(node.arguments[0] ?? node, false)
    }
    ts.forEachChild(node, walk)
  }
  walk(source)
}

export function checkArchitecture(root) {
  const files = new Set(globSync('**/*.*', { cwd: root }).map((p) => p.split(sep).join('/')))
  const errors = new Set()
  const graph = new Map()
  for (const file of files) {
    const [layer, slice, segment, name] = file.split('/')
    if (!layers.includes(layer) || !slice || (layer !== 'app' && !segment)) {
      errors.add(`${file}: expected a layer and slice or shared segment`)
      continue
    }
    if (layer !== 'app') {
      const entry = owner(file) + '/index.ts'
      if (!files.has(entry)) errors.add(`${entry}: missing public API`)
      if (layer !== 'shared' && !name && file !== entry)
        errors.add(`${file}: place implementation files in a segment`)
    }
    if (!/\.[cm]?[jt]sx?$/.test(file)) continue
    const text = readFileSync(resolve(root, file), 'utf8')
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest)
    const edges = []
    graph.set(file, edges)
    dependencies(source, (node, eager) => {
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
      if (!ts.isStringLiteralLike(node)) {
        errors.add(`${file}:${line}: expected a literal import path`)
        return
      }
      if (node.text.startsWith('/')) {
        errors.add(`${file}:${line}: use a relative import (${node.text})`)
        return
      }
      if (!node.text.startsWith('.')) return
      const path = posix.join(posix.dirname(file), node.text)
      const to = [path, path + '.ts', path + '.tsx', path + '.mjs', path + '/index.ts']
        .find((p) => files.has(p))
      const problem = to ? boundary(file, to) : 'Unresolved import inside src'
      if (problem) errors.add(`${file}:${line}: ${problem} (${node.text})`)
      if (to && eager) edges.push(to)
    })
  }

  const done = new Set()
  function checkCycles(file, path) {
    if (done.has(file)) return
    if (path.includes(file)) {
      errors.add('Circular dependency: ' + [...path.slice(path.indexOf(file)), file].join(' -> '))
      return
    }
    for (const next of graph.get(file) ?? []) checkCycles(next, [...path, file])
    done.add(file)
  }
  for (const file of graph.keys()) checkCycles(file, [])
  return [...errors].sort()
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const errors = checkArchitecture('src')
  if (errors.length) {
    console.error(errors.join('\n'))
    process.exitCode = 1
  }
}
