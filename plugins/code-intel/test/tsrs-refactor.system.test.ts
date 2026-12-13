import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import type { CodeIntelSettings } from '../src/contracts.ts'
import { codeActions, codeApplyAction, codeRename, codeRenamePreview } from '../src/contracts.ts'
import { testWorkspace } from './harness.ts'

/**
 * Rename and code actions against the TypeScript native server (`tsrs --lsp`), the default this checkout resolves.
 * Optional: the fake-server tests cover the protocol, and a missing binary is not a failure of this package.
 */
const nativeServer = await Effect.runPromise(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const candidate = path.join(globalThis.process.cwd(), 'node_modules', '.bin', 'tsrs')
    const exists = yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false))

    return exists ? candidate : undefined
  }).pipe(Effect.provide(NodeServices.layer)),
)

const nativeSettings = (server: string): CodeIntelSettings => ({
  formatting: { enabled: false },
  diagnostics: { timeoutMs: 20_000, startTimeoutMs: 25_000 },
  servers: [{ language: 'typescript', extensions: ['.ts'], command: [server, '--lsp', '--stdio'] }],
})

const rootFiles = {
  'tsconfig.json': JSON.stringify({
    compilerOptions: { strict: true, noEmit: true, allowImportingTsExtensions: true, module: 'nodenext' },
  }),
  'a.ts': 'export const greet = (n: string) => n\nexport const x = greet("a")\n',
  'b.ts': 'import { greet } from "./a.ts"\nexport const y = greet("b")\n',
  'c.ts': 'import { y } from "./b.ts"\nimport { greet, x } from "./a.ts"\nexport const z = greet("c")\n',
}

const read = (workspace: { readonly fs: { readFileString: (path: string) => Effect.Effect<string, unknown> } }, file: string) =>
  workspace.fs.readFileString(file).pipe(Effect.orElseSucceed(() => ''))

describe.skipIf(nativeServer === undefined)('real tsrs language server (skips when node_modules/.bin/tsrs is missing)', () => {
  it.live(
    'renames a symbol across three files, previewing each one and syncing the files the server never saw open',
    () =>
      Effect.gen(function* () {
        const workspace = yield* testWorkspace({ files: rootFiles, codeIntel: nativeSettings(nativeServer ?? '') })
        const preview = yield* workspace.kernel.invoke(codeRenamePreview, {
          path: 'a.ts',
          line: 1,
          col: 14,
          newName: 'hello',
          timeoutMs: 20_000,
        })
        assert.deepStrictEqual(
          preview.preview.files.map(file => file.path),
          ['a.ts', 'b.ts', 'c.ts'],
        )
        assert.match(preview.preview.editHash ?? '', /^[0-9a-f]{64}$/u, `refused: ${JSON.stringify(preview.preview.refused)}`)
        const applied = yield* workspace.kernel.invoke(codeRename, {
          path: 'a.ts',
          line: 1,
          col: 14,
          newName: 'hello',
          editHash: preview.preview.editHash ?? '',
          timeoutMs: 20_000,
        })
        assert.deepStrictEqual(
          applied.changes.map(change => change.path),
          ['a.ts', 'b.ts', 'c.ts'],
        )
        for (const file of ['a.ts', 'b.ts', 'c.ts']) {
          const text = yield* read(workspace, `${workspace.root}/${file}`)
          assert.include(text, 'hello', `${file} has the new name`)
          assert.notInclude(text, 'greet', `${file} has no old name`)
        }
      }),
    60_000,
  )

  it.live(
    'organizes imports through code.actions and applies the edit the server returned',
    () =>
      Effect.gen(function* () {
        const workspace = yield* testWorkspace({ files: rootFiles, codeIntel: nativeSettings(nativeServer ?? '') })
        const listed = yield* workspace.kernel.invoke(codeActions, {
          path: 'c.ts',
          line: 1,
          col: 1,
          only: ['source.organizeImports'],
          timeoutMs: 20_000,
        })
        // tsrs reports `source.organizeImports.ts`, so match the kind prefix the request used.
        const organize = listed.actions.find(action => action.kind?.startsWith('source.organizeImports') === true)
        assert.isTrue(organize?.applicable === true, JSON.stringify(listed.actions.map(action => [action.title, action.applicable, action.reason])))
        const applied = yield* workspace.kernel.invoke(codeApplyAction, {
          path: 'c.ts',
          line: 1,
          col: 1,
          only: ['source.organizeImports'],
          title: organize?.title ?? '',
          editHash: organize?.preview?.editHash ?? '',
          timeoutMs: 20_000,
        })
        assert.isAbove(applied.changes.length, 0)
        const text = yield* read(workspace, `${workspace.root}/c.ts`)
        assert.notInclude(text, 'import { y }', 'the unused import is gone')
        assert.include(text, 'greet', 'the used import stays')
      }),
    60_000,
  )

  it.live(
    'a caret that names no symbol: the preview says so in words, with no edit to apply',
    () =>
      Effect.gen(function* () {
        const workspace = yield* testWorkspace({
          files: {
            'tsconfig.json': JSON.stringify({ compilerOptions: { strict: true, noEmit: true } }),
            'a.ts': 'export const greet = (n: string) => n\n   \n',
          },
          codeIntel: nativeSettings(nativeServer ?? ''),
        })
        const preview = yield* workspace.kernel.invoke(codeRenamePreview, { path: 'a.ts', line: 2, col: 2, newName: 'hello', timeoutMs: 20_000 })
        assert.match(preview.note ?? '', /no symbol to rename/u)
        assert.isNull(preview.preview.editHash)
        assert.deepStrictEqual(preview.preview.files, [])
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )
})
