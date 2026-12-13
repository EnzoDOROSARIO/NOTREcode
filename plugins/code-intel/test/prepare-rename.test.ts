import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import type { CodeIntelSettings } from '../src/contracts.ts'
import { codeRename, codeRenamePreview } from '../src/contracts.ts'
import { type ScriptPaths, testWorkspace } from './harness.ts'

/**
 * A rename asks the server what is under the caret first (`textDocument/prepareRename`), as plans/17 row L3 asks: its
 * null answer is a refusal a caller can read, and the range it returns is where the rename is asked. The fixture in
 * `fixtures/prepare-rename-server.mjs` answers a rename only at the identifier's first character, so a client that keeps
 * the caret instead of the prepared range gets no edit, and it logs every method it receives.
 */
const serverShim = `import ${JSON.stringify(new URL('./fixtures/prepare-rename-server.mjs', import.meta.url).href)}\n`

type Mode = 'range' | 'null' | 'none'

/** One fake server per mode, writing its request log into the test's own workspace. */
const settingsFor =
  (mode: Mode) =>
  (paths: ScriptPaths): CodeIntelSettings => ({
    formatting: { enabled: false },
    diagnostics: { timeoutMs: 2_000, startTimeoutMs: 6_000 },
    servers: [
      {
        language: 'typescript',
        extensions: ['.ts'],
        command: [paths.execPath, `${paths.root}/prepare-rename-server.mjs`],
        environment: { PREPARE_MODE: mode, PREPARE_LOG: `${paths.root}/requests.log` },
      },
    ],
  })

interface Workspace {
  readonly root: string
  readonly fs: { readFileString: (path: string) => Effect.Effect<string, unknown> }
}

const requests = (workspace: Workspace): Effect.Effect<ReadonlyArray<string>> =>
  workspace.fs.readFileString(`${workspace.root}/requests.log`).pipe(
    Effect.orElseSucceed(() => ''),
    Effect.map(text => text.split('\n').filter(line => line !== '')),
  )

const start = (mode: Mode, files: Record<string, string>) =>
  Effect.gen(function* () {
    const workspace = yield* testWorkspace({ files, codeIntel: settingsFor(mode) })
    yield* workspace.fs.writeFileString(`${workspace.root}/prepare-rename-server.mjs`, serverShim)

    return workspace
  })

describe('a rename asks the server to prepare it first', () => {
  it.live(
    'a caret on no symbol is refused in words, and no rename is ever sent',
    () =>
      Effect.gen(function* () {
        const workspace = yield* start('null', { 'src/a.ts': 'const a = greet\n   \n' })
        const preview = yield* workspace.kernel.invoke(codeRenamePreview, { path: 'src/a.ts', line: 2, col: 2, newName: 'hello' })
        assert.match(preview.note ?? '', /no symbol to rename here: put the caret on a name/u)
        assert.deepStrictEqual(preview.preview.files, [])
        assert.deepStrictEqual(preview.preview.refused, [])
        assert.isNull(preview.preview.editHash)
        assert.deepStrictEqual(preview.servers, [])
        const failed = yield* Effect.flip(workspace.kernel.invoke(codeRename, { path: 'src/a.ts', line: 2, col: 2, newName: 'hello', editHash: 'whatever' }))
        assert.isTrue(failed._tag === 'CodeEditFailed' && failed.reason === 'nothing', `got ${failed._tag}`)
        assert.match(failed.message, /no symbol to rename here: put the caret on a name/u)
        assert.match(failed.hint ?? '', /caret/u)
        const sent = yield* requests(workspace)
        assert.include(sent, 'textDocument/prepareRename')
        assert.notInclude(sent, 'textDocument/rename')
      }),
    10_000,
  )

  it.live(
    'the range the server prepares is where the rename is asked, so the preview shows that symbol',
    () =>
      Effect.gen(function* () {
        const workspace = yield* start('range', { 'src/a.ts': 'const a = greet\n' })
        // The caret sits inside `greet`; the server answers a rename only at the identifier's first character.
        const preview = yield* workspace.kernel.invoke(codeRenamePreview, { path: 'src/a.ts', line: 1, col: 15, newName: 'hello' })
        assert.isNull(preview.note)
        assert.strictEqual(preview.preview.files.length, 1)
        assert.deepStrictEqual(preview.preview.refused, [])
        assert.isNotNull(preview.preview.editHash)
        assert.match(preview.preview.files[0]?.diff ?? '', /-const a = greet/u)
        assert.match(preview.preview.files[0]?.diff ?? '', /\+const a = hello/u)
        const sent = yield* requests(workspace)
        assert.include(sent, 'textDocument/prepareRename')
        assert.include(sent, 'textDocument/rename')
      }),
    10_000,
  )

  it.live(
    'a server that advertises a bare rename provider is never asked to prepare',
    () =>
      Effect.gen(function* () {
        const workspace = yield* start('none', { 'src/a.ts': 'const a = greet\n' })
        // At the identifier's first character, so the server answers without a prepared range.
        const preview = yield* workspace.kernel.invoke(codeRenamePreview, { path: 'src/a.ts', line: 1, col: 11, newName: 'hello' })
        assert.isNull(preview.note)
        assert.strictEqual(preview.preview.files.length, 1)
        assert.isNotNull(preview.preview.editHash)
        const sent = yield* requests(workspace)
        assert.notInclude(sent, 'textDocument/prepareRename')
        assert.include(sent, 'textDocument/rename')
      }),
    10_000,
  )
})
