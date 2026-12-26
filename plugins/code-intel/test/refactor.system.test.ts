import { assert, describe, it } from '@effect/vitest'
import { withApproval } from '@notrecode/kernel/approval'
import { withInvocation } from '@notrecode/kernel/invocation'
import { fsApplyPatch, fsEdit, fsRead, fsWrite } from '@notrecode/tools-core/contracts'
import { Effect } from 'effect'
import type { CodeIntelSettings } from '../src/contracts.ts'
import { codeActions, codeApplyAction, codeRename, codeRenamePreview } from '../src/contracts.ts'
import { agentIn, testWorkspace } from './harness.ts'

/**
 * The fake server, with per-test env switches: `FAKE_LSP_RENAME_MODE`, `FAKE_LSP_EXTRA`, `FAKE_LSP_OPEN_LOG`. A switch may
 * be a function of the workspace root, for a log file the test reads back.
 */
const fakeServers =
  (environment: Record<string, string> | ((root: string) => Record<string, string>) = {}) =>
  (scripts: { readonly execPath: string; readonly lsp: string; readonly root: string }): CodeIntelSettings => ({
    formatting: { enabled: false },
    diagnostics: { timeoutMs: 2_000, startTimeoutMs: 6_000 },
    servers: [
      {
        language: 'typescript',
        extensions: ['.ts'],
        command: [scripts.execPath, scripts.lsp],
        environment: typeof environment === 'function' ? environment(scripts.root) : environment,
      },
    ],
  })

const read = (workspace: { readonly fs: { readFileString: (path: string) => Effect.Effect<string, unknown> } }, root: string, path: string) =>
  workspace.fs.readFileString(`${root}/${path}`).pipe(Effect.orElseSucceed(() => '<missing>'))

describe('rename and code actions through the fake language server', () => {
  it.live(
    'renamePreview returns a per-file diff and a hash without touching the disk',
    () =>
      Effect.gen(function* () {
        const workspace = yield* testWorkspace({ files: { 'src/a.ts': 'const a = greet\n' }, codeIntel: fakeServers() })
        const preview = yield* workspace.kernel.invoke(codeRenamePreview, { path: 'src/a.ts', line: 1, col: 12, newName: 'hello' })
        assert.strictEqual(preview.servers[0], 'typescript')
        assert.isNull(preview.note)
        assert.strictEqual(preview.preview.files.length, 1)
        const file = preview.preview.files[0]
        assert.strictEqual(file?.path, 'src/a.ts')
        assert.strictEqual(file?.action, 'update')
        assert.match(file?.diff ?? '', /-const a = greet/u)
        assert.match(file?.diff ?? '', /\+const a = hello/u)
        assert.match(preview.preview.editHash ?? '', /^[0-9a-f]{64}$/u)
        assert.isFalse(preview.preview.deletes)
        assert.deepStrictEqual(preview.preview.refused, [])
        assert.strictEqual(yield* read(workspace, workspace.root, 'src/a.ts'), 'const a = greet\n')
      }),
    10_000,
  )

  it.live(
    'code.rename with that hash writes through fs.applyPatch and records a read receipt',
    () =>
      Effect.gen(function* () {
        const workspace = yield* testWorkspace({ files: { 'src/a.ts': 'const a = greet\n' }, codeIntel: fakeServers() })
        const preview = yield* workspace.kernel.invoke(codeRenamePreview, { path: 'src/a.ts', line: 1, col: 12, newName: 'hello' })
        const applied = yield* workspace.kernel.invoke(codeRename, {
          path: 'src/a.ts',
          line: 1,
          col: 12,
          newName: 'hello',
          editHash: preview.preview.editHash ?? '',
        })
        assert.deepStrictEqual(applied.changes, [{ path: 'src/a.ts', action: 'update', movedTo: null }])
        assert.strictEqual(yield* read(workspace, workspace.root, 'src/a.ts'), 'const a = hello\n')
        // The receipt came from tools-core's writer, so an fs.edit right after needs no fs.read.
        const edited = yield* workspace.kernel.invoke(fsEdit, { path: 'src/a.ts', edits: [{ old: '= hello', new: '= bye' }] })
        assert.strictEqual(edited.exact, 1)
        assert.strictEqual(edited.fuzzy, 0)
      }),
    10_000,
  )

  it.live(
    'a file the server names but never opened is synced before its ranges are trusted',
    () =>
      Effect.gen(function* () {
        const workspace = yield* testWorkspace({
          files: { 'src/a.ts': 'const a = greet\n', 'src/b.ts': 'import { greet } from "./a.ts"\n' },
          codeIntel: fakeServers(root => ({ FAKE_LSP_EXTRA: 'src/b.ts', FAKE_LSP_OPEN_LOG: `${root}/opens.log` })),
        })
        const preview = yield* workspace.kernel.invoke(codeRenamePreview, { path: 'src/a.ts', line: 1, col: 12, newName: 'hello' })
        assert.deepStrictEqual(
          preview.preview.files.map(file => file.path),
          ['src/a.ts', 'src/b.ts'],
        )
        // didOpen is a notification with no answer; the server handles messages in order, so a later request answered
        // means it logged the open first.
        yield* workspace.kernel.invoke(codeRenamePreview, { path: 'src/a.ts', line: 1, col: 12, newName: 'hello' })
        const logged = yield* read(workspace, workspace.root, 'opens.log')
        assert.include(logged, '/src/b.ts')
      }),
    10_000,
  )

  it.live(
    'a stale hash is refused and the file keeps the newer content',
    () =>
      Effect.gen(function* () {
        const workspace = yield* testWorkspace({ files: { 'src/a.ts': 'const a = greet\n' }, codeIntel: fakeServers() })
        const preview = yield* workspace.kernel.invoke(codeRenamePreview, { path: 'src/a.ts', line: 1, col: 12, newName: 'hello' })
        yield* workspace.kernel.invoke(fsRead, { path: 'src/a.ts' })
        yield* workspace.kernel.invoke(fsWrite, { path: 'src/a.ts', content: 'const a = greet\n// later\n' })
        const failed = yield* Effect.flip(
          workspace.kernel.invoke(codeRename, {
            path: 'src/a.ts',
            line: 1,
            col: 12,
            newName: 'hello',
            editHash: preview.preview.editHash ?? '',
          }),
        )
        assert.isTrue(failed._tag === 'CodeEditFailed' && failed.reason === 'stale', `got ${failed._tag}`)
        assert.strictEqual(yield* read(workspace, workspace.root, 'src/a.ts'), 'const a = greet\n// later\n')
      }),
    10_000,
  )

  it.live(
    'a stale document version is refused in the preview and on apply',
    () =>
      Effect.gen(function* () {
        const workspace = yield* testWorkspace({
          files: { 'src/a.ts': 'const a = greet\n' },
          codeIntel: fakeServers({ FAKE_LSP_RENAME_MODE: 'stale-version' }),
        })
        const preview = yield* workspace.kernel.invoke(codeRenamePreview, { path: 'src/a.ts', line: 1, col: 12, newName: 'hello' })
        assert.isNull(preview.preview.editHash)
        assert.match(preview.preview.refused[0]?.reason ?? '', /version/u)
        const failed = yield* Effect.flip(workspace.kernel.invoke(codeRename, { path: 'src/a.ts', line: 1, col: 12, newName: 'hello', editHash: 'whatever' }))
        assert.isTrue(failed._tag === 'CodeEditFailed' && failed.reason === 'refused', `got ${failed._tag}`)
        assert.strictEqual(yield* read(workspace, workspace.root, 'src/a.ts'), 'const a = greet\n')
      }),
    10_000,
  )

  it.live(
    'a null rename answer is a note in the preview and a nothing refusal on apply',
    () =>
      Effect.gen(function* () {
        const workspace = yield* testWorkspace({
          files: { 'src/a.ts': 'const a = greet\n' },
          codeIntel: fakeServers({ FAKE_LSP_RENAME_MODE: 'null' }),
        })
        const preview = yield* workspace.kernel.invoke(codeRenamePreview, { path: 'src/a.ts', line: 1, col: 12, newName: 'hello' })
        assert.match(preview.note ?? '', /no symbol/u)
        assert.deepStrictEqual(preview.preview.files, [])
        const failed = yield* Effect.flip(workspace.kernel.invoke(codeRename, { path: 'src/a.ts', line: 1, col: 12, newName: 'hello', editHash: 'whatever' }))
        assert.isTrue(failed._tag === 'CodeEditFailed' && failed.reason === 'nothing', `got ${failed._tag}`)
      }),
    10_000,
  )

  it.live(
    'code.actions lists applicable actions with previews and refuses the rest with a reason',
    () =>
      Effect.gen(function* () {
        const workspace = yield* testWorkspace({ files: { 'src/a.ts': 'const a = BOOM\n' }, codeIntel: fakeServers() })
        const listed = yield* workspace.kernel.invoke(codeActions, { path: 'src/a.ts', line: 1, col: 1 })
        const byTitle = new Map(listed.actions.map(action => [action.title, action]))
        const fix = byTitle.get('Fix BOOM')
        assert.isTrue(fix?.applicable)
        assert.isTrue(fix?.preferred)
        assert.match(fix?.preview?.files[0]?.diff ?? '', /\+BAM!/u)
        const organize = byTitle.get('Organize imports')
        assert.isTrue(organize?.applicable, JSON.stringify(organize))
        assert.match(organize?.preview?.files[0]?.diff ?? '', /\+\/\/ organized/u)
        const command = byTitle.get('Run server command')
        assert.isFalse(command?.applicable)
        assert.match(command?.reason ?? '', /server command/u)
        const disabled = byTitle.get('Disabled action')
        assert.strictEqual(disabled?.reason, 'nothing selected')
        assert.isFalse(disabled?.applicable)
        const both = byTitle.get('Edit and command')
        assert.isFalse(both?.applicable)
        assert.isNull(both?.preview)
      }),
    10_000,
  )

  it.live(
    'code.applyAction creates, renames and deletes files, and needs allowDelete for a deletion',
    () =>
      Effect.gen(function* () {
        const workspace = yield* testWorkspace({ files: { 'src/a.ts': 'const a = 1\n' }, codeIntel: fakeServers() })
        const listed = yield* workspace.kernel.invoke(codeActions, { path: 'src/a.ts', line: 1, col: 1 })
        const hashOf = (title: string) => listed.actions.find(action => action.title === title)?.preview?.editHash ?? ''

        const extracted = yield* workspace.kernel.invoke(codeApplyAction, {
          path: 'src/a.ts',
          line: 1,
          col: 1,
          title: 'Extract to new file',
          editHash: hashOf('Extract to new file'),
        })
        assert.deepStrictEqual(extracted.changes, [{ path: 'extracted.ts', action: 'add', movedTo: null }])
        assert.strictEqual(yield* read(workspace, workspace.root, 'extracted.ts'), 'export const extracted = 1\n')

        const listedAgain = yield* workspace.kernel.invoke(codeActions, { path: 'src/a.ts', line: 1, col: 1 })
        const renameHash = listedAgain.actions.find(action => action.title === 'Rename file')?.preview?.editHash ?? ''
        const renamed = yield* workspace.kernel.invoke(codeApplyAction, {
          path: 'src/a.ts',
          line: 1,
          col: 1,
          title: 'Rename file',
          editHash: renameHash,
        })
        assert.deepStrictEqual(renamed.changes, [{ path: 'src/a.ts', action: 'update', movedTo: 'src/a.renamed.ts' }])
        assert.strictEqual(yield* read(workspace, workspace.root, 'src/a.renamed.ts'), 'const a = 1\n')
        assert.strictEqual(yield* read(workspace, workspace.root, 'src/a.ts'), '<missing>')

        const listedThird = yield* workspace.kernel.invoke(codeActions, { path: 'src/a.renamed.ts', line: 1, col: 1 })
        const deleteHash = listedThird.actions.find(action => action.title === 'Delete file')?.preview?.editHash ?? ''
        const needsAllow = yield* Effect.flip(
          workspace.kernel.invoke(codeApplyAction, {
            path: 'src/a.renamed.ts',
            line: 1,
            col: 1,
            title: 'Delete file',
            editHash: deleteHash,
          }),
        )
        assert.isTrue(needsAllow._tag === 'CodeEditFailed' && needsAllow.reason === 'deletes', `got ${needsAllow._tag}`)
        yield* workspace.kernel.invoke(codeApplyAction, {
          path: 'src/a.renamed.ts',
          line: 1,
          col: 1,
          title: 'Delete file',
          editHash: deleteHash,
          allowDelete: true,
        })
        assert.strictEqual(yield* read(workspace, workspace.root, 'src/a.renamed.ts'), '<missing>')

        const unknown = yield* Effect.flip(workspace.kernel.invoke(codeApplyAction, { path: 'extracted.ts', line: 1, col: 1, title: 'Nope', editHash: 'x' }))
        assert.isTrue(unknown._tag === 'CodeEditFailed' && unknown.reason === 'not-found', `got ${unknown._tag}`)
      }),
    15_000,
  )

  it.live(
    'ask mode asks for the outer rename, and only the same call re-runs under the grant',
    () =>
      Effect.gen(function* () {
        const workspace = yield* testWorkspace({
          files: { 'src/a.ts': 'const a = greet\n' },
          codeIntel: fakeServers(),
          approvals: {},
        })
        const agent = agentIn('t-rename', workspace.root)
        // Under ask the preview re-runs the plan the same way; the mutation parks as one approval on code.rename.
        const preview = yield* workspace.kernel.invoke(codeRenamePreview, { path: 'src/a.ts', line: 1, col: 12, newName: 'hello' })
        const input = { path: 'src/a.ts', line: 1, col: 12, newName: 'hello', editHash: preview.preview.editHash ?? '' }
        const asked = yield* Effect.flip(workspace.kernel.invoke(codeRename, input).pipe(withInvocation(agent)))
        assert.isTrue(asked._tag === 'ApprovalRequired', `got ${asked._tag}`)
        assert.strictEqual(asked._tag === 'ApprovalRequired' ? asked.operationId : '', 'code.rename')
        assert.strictEqual(yield* read(workspace, workspace.root, 'src/a.ts'), 'const a = greet\n')
        const grant = workspace.issuer.issue({ operationId: 'code.rename', input, by: 'alice' })
        const applied = yield* workspace.kernel.invoke(codeRename, input).pipe(withInvocation(agent), withApproval(grant))
        assert.deepStrictEqual(applied.changes, [{ path: 'src/a.ts', action: 'update', movedTo: null }])
        assert.strictEqual(yield* read(workspace, workspace.root, 'src/a.ts'), 'const a = hello\n')
      }),
    10_000,
  )

  it.live(
    "with an untrusted plugin the re-run still asks: the bridge needs 'code-intel' in the trusted issuers",
    () =>
      Effect.gen(function* () {
        const workspace = yield* testWorkspace({
          files: { 'src/a.ts': 'const a = greet\n' },
          codeIntel: fakeServers(),
          approvals: {},
          issuers: [],
        })
        const agent = agentIn('t-untrusted', workspace.root)
        const preview = yield* workspace.kernel.invoke(codeRenamePreview, { path: 'src/a.ts', line: 1, col: 12, newName: 'hello' })
        const input = { path: 'src/a.ts', line: 1, col: 12, newName: 'hello', editHash: preview.preview.editHash ?? '' }
        const asked = yield* Effect.flip(workspace.kernel.invoke(codeRename, input).pipe(withInvocation(agent)))
        assert.strictEqual(asked._tag, 'ApprovalRequired')
        const grant = workspace.issuer.issue({ operationId: 'code.rename', input, by: 'alice' })
        const again = yield* Effect.flip(workspace.kernel.invoke(codeRename, input).pipe(withInvocation(agent), withApproval(grant)))
        assert.isTrue(again._tag === 'ApprovalRequired', `got ${again._tag}`)
        assert.strictEqual(yield* read(workspace, workspace.root, 'src/a.ts'), 'const a = greet\n')
      }),
    10_000,
  )

  it.live(
    'the grant covers the exact patch only: another fs.applyPatch still asks',
    () =>
      Effect.gen(function* () {
        const workspace = yield* testWorkspace({
          files: { 'src/a.ts': 'const a = greet\n' },
          codeIntel: fakeServers(),
          approvals: {},
        })
        const agent = agentIn('t-exact', workspace.root)
        const preview = yield* workspace.kernel.invoke(codeRenamePreview, { path: 'src/a.ts', line: 1, col: 12, newName: 'hello' })
        const renameInput = { path: 'src/a.ts', line: 1, col: 12, newName: 'hello', editHash: preview.preview.editHash ?? '' }
        const granted = workspace.issuer.issue({ operationId: 'code.rename', input: renameInput, by: 'alice' })
        // A patch nobody approved, run under the rename's grant: the nested tool still asks for its own call.
        const other = yield* Effect.flip(
          workspace.kernel
            .invoke(fsApplyPatch, { patch: '*** Begin Patch\n*** Add File: other.txt\n+x\n*** End Patch\n' })
            .pipe(withInvocation(agent), withApproval(granted)),
        )
        assert.strictEqual(other._tag, 'ApprovalRequired')
        assert.strictEqual(yield* read(workspace, workspace.root, 'other.txt'), '<missing>')
      }),
    10_000,
  )

  it.live(
    'a CRLF file is refused with the exactness reason instead of being normalized',
    () =>
      Effect.gen(function* () {
        const workspace = yield* testWorkspace({ files: { 'src/crlf.ts': 'const a = greet\r\nconst b = 2\r\n' }, codeIntel: fakeServers() })
        const preview = yield* workspace.kernel.invoke(codeRenamePreview, { path: 'src/crlf.ts', line: 1, col: 12, newName: 'hello' })
        assert.isNull(preview.preview.editHash)
        assert.match(preview.preview.refused[0]?.reason ?? '', /CRLF/u)
        assert.strictEqual(yield* read(workspace, workspace.root, 'src/crlf.ts'), 'const a = greet\r\nconst b = 2\r\n')
      }),
    10_000,
  )

  it.live(
    'a path outside the workspace is a note in the preview and a no-server refusal on apply',
    () =>
      Effect.gen(function* () {
        const workspace = yield* testWorkspace({ files: { 'src/a.ts': 'const a = greet\n' }, codeIntel: fakeServers() })
        const preview = yield* workspace.kernel.invoke(codeRenamePreview, { path: '../escape.ts', line: 1, col: 1, newName: 'x' })
        assert.match(preview.note ?? '', /no language server/u)
        assert.deepStrictEqual(preview.preview.files, [])
        const failed = yield* Effect.flip(workspace.kernel.invoke(codeRename, { path: '../escape.ts', line: 1, col: 1, newName: 'x', editHash: 'whatever' }))
        assert.isTrue(failed._tag === 'CodeEditFailed' && failed.reason === 'no-server', `got ${failed._tag}`)
      }),
    10_000,
  )
})
