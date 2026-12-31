import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { checkArchitecture } from '../scripts/check-fsd.mjs'

function check(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'niten-fsd-'))
  try {
    for (const [name, source] of Object.entries(files)) {
      mkdirSync(dirname(join(root, name)), { recursive: true })
      writeFileSync(join(root, name), source)
    }
    return checkArchitecture(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test('allow public imports, private implementation and named entity contracts', () => {
  assert.deepEqual(check({
    'app/main.tsx': "import { Editor } from '../pages/editor/index.ts'",
    'pages/editor/index.ts': "export { Editor } from './ui/Editor.tsx'",
    'pages/editor/ui/Editor.tsx': "import '../../../entities/workspace/index.ts'",
    'entities/workspace/index.ts': "import type { SD } from '../profile/@x/workspace.ts'",
    'entities/profile/@x/workspace.ts': "export type { SD } from '../model/types.ts'",
    'entities/profile/model/types.ts': 'export type SD = {}',
    'entities/profile/index.ts': "import '../../shared/ui/index.ts'",
    'shared/ui/index.ts': "import '../lib/index.ts'",
    'shared/lib/index.ts': "import 'solid-js'",
  }), [])
})

test('inspect type references, re-exports, dynamic imports and CSS boundaries', () => {
  const errors = check({
    'features/a/index.ts': [
      "import type { T } from '../b/index.ts'",
      "export * from '../../pages/editor/index.ts'",
      "type X = import('../../entities/profile/model/types.ts').SD",
      "const load = () => import('../../entities/profile/@x/a.ts')",
      "import '../../shared/ui/base.css'",
    ].join('\n'),
    'features/b/index.ts': '',
    'pages/editor/index.ts': '',
    'entities/profile/index.ts': '',
    'entities/profile/model/types.ts': '',
    'entities/profile/@x/a.ts': '',
    'shared/ui/index.ts': '',
    'shared/ui/base.css': '',
  })
  assert.equal(errors.length, 5)
  assert.match(errors[0], /:1: Cross-slice/)
  assert.match(errors[1], /:2: Import from a higher layer/)
  assert.match(errors[2], /:3: Import through entities\/profile\/index.ts/)
  assert.match(errors[3], /:4: Import through entities\/profile\/index.ts/)
  assert.match(errors[4], /:5: Import through shared\/ui\/index.ts/)
})

test('scope entity contracts to their named consumer and keep internal imports direct', () => {
  const errors = check({
    'entities/guide/index.ts': "import '../profile/@x/workspace.ts'",
    'entities/profile/index.ts': '',
    'entities/profile/@x/workspace.ts': "import '../index.ts'",
  })
  assert.equal(errors.length, 2)
  assert.match(errors[0], /Cross-slice/)
  assert.match(errors[1], /direct internal import/)
})

test('reject flat files and missing public entry points', () => {
  const errors = check({ 'app.tsx': '', 'features/one.tsx': '', 'features/a/form.tsx': '' })
  assert.equal(errors.length, 4)
  assert.match(errors.join('\n'), /missing public API/)
  assert.match(errors.join('\n'), /implementation files in a segment/)
})

test('reject imports that cannot be checked within the source tree', () => {
  const errors = check({
    'app/main.ts': [
      "import '/src/widgets/form/ui/private.ts'",
      "export * from '../../external.ts'",
      'const load = (name: string) => import(name)',
    ].join('\n'),
  })
  assert.equal(errors.length, 3)
  assert.match(errors[0], /relative import/)
  assert.match(errors[1], /Unresolved import/)
  assert.match(errors[2], /literal import/)
})

test('flag eager cycles without treating type-only or lazy edges as eager', () => {
  const files = {
    'app/a.ts': "export { B } from './b.ts'",
    'app/b.ts': "import { type A } from './a.ts'; const load = () => import('./a.ts')",
  }
  assert.deepEqual(check(files), [])
  const errors = check({ ...files, 'app/b.ts': "import './a.ts'" })
  assert.equal(errors.length, 1)
  assert.match(errors[0], /Circular dependency/)
})

test('editor and demo source trees respect their public APIs', () => {
  assert.deepEqual(checkArchitecture('src'), [])
})
