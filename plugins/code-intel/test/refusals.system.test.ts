import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import type { CodeIntelSettings } from '../src/contracts.ts'
import { codeActions, codeApplyAction, codeRename, codeRenamePreview } from '../src/contracts.ts'
import { testWorkspace } from './harness.ts'

/**
 * The gaps the rename and code-action design leaves open are refusals a caller can read, never silent writes:
 * [plans/17](../../../plans/17-verification-debt.md) row L3. Each case here names one refusal and the recovery path,
 * so a change that starts executing what the plugin used to refuse fails in this file first.
 */
const fakeServers =
  () =>
  (scripts: { readonly execPath: string; readonly lsp: string }): CodeIntelSettings => ({
    formatting: { enabled: false },
    diagnostics: { timeoutMs: 2_000, startTimeoutMs: 6_000 },
    servers: [{ language: 'typescript', extensions: ['.ts'], command: [scripts.execPath, scripts.lsp] }],
  })

const read = (workspace: { readonly fs: { readFileString: (path: string) => Effect.Effect<string, unknown> } }, root: string, path: string) =>
  workspace.fs.readFileString(`${root}/${path}`).pipe(Effect.orElseSucceed(() => '<missing>'))

describe('rename and code-action refusals through the fake language server', () => {
  it.live(
    'a caret that names no symbol previews a refusal instead of renaming',
    () =>
      Effect.gen(function* () {
        // `textDocument/prepareRename` is never sent: the client asks for a rename at a caret sitting on whitespace and
        // the server's null answer is reported as the refusal, with no hash an apply could run.
        const workspace = yield* testWorkspace({ files: { 'src/a.ts': 'const a = greet\n   \n' }, codeIntel: fakeServers() })
        const preview = yield* workspace.kernel.invoke(codeRenamePreview, { path: 'src/a.ts', line: 2, col: 2, newName: 'hello' })
        assert.match(preview.note ?? '', /no symbol/u)
        assert.deepStrictEqual(preview.preview.files, [])
        assert.deepStrictEqual(preview.preview.refused, [])
        assert.isNull(preview.preview.editHash)
        assert.deepStrictEqual(preview.servers, [])
        assert.strictEqual(yield* read(workspace, workspace.root, 'src/a.ts'), 'const a = greet\n   \n')
        const failed = yield* Effect.flip(workspace.kernel.invoke(codeRename, { path: 'src/a.ts', line: 2, col: 2, newName: 'hello', editHash: 'whatever' }))
        assert.isTrue(failed._tag === 'CodeEditFailed' && failed.reason === 'nothing', `got ${failed._tag}`)
        assert.match(failed.hint ?? '', /symbol/u)
      }),
    10_000,
  )

  it.live(
    'a server Command action lists as not applicable with its reason and never runs',
    () =>
      Effect.gen(function* () {
        const workspace = yield* testWorkspace({ files: { 'src/a.ts': 'const a = 1\n' }, codeIntel: fakeServers() })
        const listed = yield* workspace.kernel.invoke(codeActions, { path: 'src/a.ts', line: 1, col: 1 })
        const command = listed.actions.find(action => action.title === 'Run server command')
        assert.isDefined(command)
        assert.isFalse(command?.applicable)
        assert.strictEqual(command?.reason, 'runs a server command that notrecode does not execute')
        assert.isNull(command?.preview)
        assert.strictEqual(command?.kind, null)
        assert.isFalse(command?.preferred)
        const refused = yield* Effect.flip(
          workspace.kernel.invoke(codeApplyAction, { path: 'src/a.ts', line: 1, col: 1, title: 'Run server command', editHash: '' }),
        )
        assert.isTrue(refused._tag === 'CodeEditFailed' && refused.reason === 'refused', `got ${refused._tag}`)
        assert.match(refused.message, /server command/u)
        assert.strictEqual(yield* read(workspace, workspace.root, 'src/a.ts'), 'const a = 1\n')
      }),
    10_000,
  )

  it.live(
    'a file the hunk form cannot reproduce is refused with the reason instead of written whole',
    () =>
      Effect.gen(function* () {
        // No final newline: the patch `fs.applyPatch` renders cannot reproduce the file, and the plugin refuses rather
        // than substituting one full-file chunk outside the preview's own fallback.
        const workspace = yield* testWorkspace({ files: { 'src/noeol.ts': 'const a = greet' }, codeIntel: fakeServers() })
        const preview = yield* workspace.kernel.invoke(codeRenamePreview, { path: 'src/noeol.ts', line: 1, col: 12, newName: 'hello' })
        assert.isNull(preview.preview.editHash)
        assert.strictEqual(preview.preview.refused.length, 1)
        assert.strictEqual(preview.preview.refused[0]?.path, 'src/noeol.ts')
        assert.match(preview.preview.refused[0]?.reason ?? '', /no final newline/u)
        assert.match(preview.preview.refused[0]?.reason ?? '', /fs\.edit/u)
        assert.isNull(preview.note)
        assert.strictEqual(yield* read(workspace, workspace.root, 'src/noeol.ts'), 'const a = greet')
        const failed = yield* Effect.flip(
          workspace.kernel.invoke(codeRename, { path: 'src/noeol.ts', line: 1, col: 12, newName: 'hello', editHash: 'whatever' }),
        )
        assert.isTrue(failed._tag === 'CodeEditFailed' && failed.reason === 'refused', `got ${failed._tag}`)
        assert.match(failed.message, /no final newline/u)
        assert.strictEqual(yield* read(workspace, workspace.root, 'src/noeol.ts'), 'const a = greet')
      }),
    10_000,
  )
})
