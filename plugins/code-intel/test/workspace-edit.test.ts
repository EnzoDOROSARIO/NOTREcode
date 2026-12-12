import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Option, Path, Schema } from 'effect'
import { Digest } from 'effect/crypto'
import { applyChunks, parsePatch } from '@notrecode/tools-core/patch'
import type { FileChange } from '../src/workspace-edit.ts'
import { WorkspacePaths } from '../src/workspace.ts'
import {
  ActionOrCommand,
  CodeAction,
  type Plan,
  type ReadResult,
  type WorkspaceEdit,
  WorkspaceEdit as WorkspaceEditSchema,
  WorkspaceEdits,
} from '../src/workspace-edit.ts'

const root = '/workspace'

const uriIn = (path: Path.Path, relative: string) => WorkspacePaths.uriOf({ path, absolute: path.join(root, relative) })

interface PlanOptions {
  readonly files: Readonly<Record<string, string>>
  readonly edit: WorkspaceEdit
  readonly versions?: (uri: string) => number | undefined
}

/** Plans against an in-memory tree: nothing is read from disk, so a refusal can only come from the plan itself. */
const planFor = (options: PlanOptions): Effect.Effect<Plan, never, Path.Path> =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    return yield* WorkspaceEdits.planWorkspaceEdit({
      edit: options.edit,
      root,
      path,
      read: absolute =>
        Effect.sync((): ReadResult => {
          const text = options.files[absolute]
          return text === undefined ? { _tag: 'Missing' } : { _tag: 'File', text }
        }),
      versions: options.versions ?? (() => undefined),
    })
  })

const appliedOnce = (change: FileChange, fullFile: ReadonlySet<string>): string | undefined => {
  const parsed = parsePatch(WorkspaceEdits.patchOf([change], fullFile))
  if (parsed._tag !== 'Parsed') return undefined
  const hunk = parsed.hunks[0]
  if (hunk === undefined) return undefined
  if (hunk._tag === 'Add') return hunk.content
  if (hunk._tag !== 'Update') return undefined
  const applied = applyChunks(change.before ?? '', hunk.chunks)
  return applied.ok ? applied.content : undefined
}

describe('decoded server answers', () => {
  it.live('decodes changes and documentChanges, keeping annotated edits and ignoring excess options', () =>
    Effect.sync(() => {
      const decoded = Option.getOrThrow(
        Schema.decodeUnknownOption(WorkspaceEditSchema)({
          changes: {
            'file:///workspace/src/a.ts': [
              { range: { start: { line: 1, character: 0 }, end: { line: 1, character: 2 } }, newText: 'X', annotation: 'preferred' },
            ],
          },
          documentChanges: [
            { kind: 'create', uri: 'file:///workspace/src/b.ts', options: { ignoreIfExists: true, extra: 'ignored' } },
            { textDocument: { uri: 'file:///workspace/src/a.ts', version: 3 }, edits: [] },
          ],
        }),
      )
      assert.strictEqual(decoded.changes?.['file:///workspace/src/a.ts']?.[0]?.newText, 'X')
      assert.strictEqual(decoded.documentChanges?.length, 2)
      const [created, text] = decoded.documentChanges ?? []
      assert.isTrue(created !== undefined && 'kind' in created && created.kind === 'create')
      assert.isTrue(text !== undefined && !('kind' in text))
    }),
  )

  it.live('decodes a bare Command before an action, and keeps a disabled reason', () =>
    Effect.sync(() => {
      // The Command branch comes first, so an object with both an edit and a command decodes as a command only.
      const both = Option.getOrThrow(
        Schema.decodeUnknownOption(ActionOrCommand)({ title: 'Edit and command', kind: 'refactor', edit: { changes: {} }, command: 'fake.after' }),
      )
      assert.isFalse('edit' in both)
      assert.strictEqual(both.command, 'fake.after')
      const command = Option.getOrThrow(Schema.decodeUnknownOption(ActionOrCommand)({ title: 'Run server command', command: 'fake.run' }))
      assert.isFalse('kind' in command)
      const disabled = Option.getOrThrow(
        Schema.decodeUnknownOption(CodeAction)({ title: 'Disabled action', kind: 'refactor', disabled: { reason: 'nothing selected' } }),
      )
      assert.strictEqual(disabled.disabled?.reason, 'nothing selected')
    }),
  )
})

describe('applyTextEdits', () => {
  it.live('reads LSP positions as 0-based, so line 0 is the first line', () =>
    Effect.sync(() => {
      const text = 'const a = greet\n'
      assert.deepStrictEqual(
        WorkspaceEdits.applyTextEdits(text, [{ range: { start: { line: 0, character: 10 }, end: { line: 0, character: 15 } }, newText: 'hello' }]),
        { ok: true, text: 'const a = hello\n' },
      )
      assert.deepStrictEqual(
        WorkspaceEdits.applyTextEdits(text, [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, newText: 'const ' }]),
        { ok: true, text: 'const const a = greet\n' },
      )
    }),
  )

  it.live('resolves line and character offsets on CRLF text, clamping past the end of a line', () =>
    Effect.sync(() => {
      const text = 'ab\r\ncd\r\nef\r\n'
      assert.deepStrictEqual(
        WorkspaceEdits.applyTextEdits(text, [{ range: { start: { line: 0, character: 9 }, end: { line: 0, character: 9 } }, newText: '!' }]),
        {
          ok: true,
          text: 'ab!\r\ncd\r\nef\r\n',
        },
      )
      assert.deepStrictEqual(
        WorkspaceEdits.applyTextEdits(text, [{ range: { start: { line: 1, character: 1 }, end: { line: 1, character: 2 } }, newText: 'X' }]),
        {
          ok: true,
          text: 'ab\r\ncX\r\nef\r\n',
        },
      )
      assert.deepStrictEqual(
        WorkspaceEdits.applyTextEdits(text, [{ range: { start: { line: 2, character: 0 }, end: { line: 3, character: 0 } }, newText: '' }]),
        {
          ok: true,
          text: 'ab\r\ncd\r\n',
        },
      )
      assert.deepStrictEqual(
        WorkspaceEdits.applyTextEdits(text, [{ range: { start: { line: 0, character: 0 }, end: { line: 1, character: 1 } }, newText: 'Q' }]),
        {
          ok: true,
          text: 'Qd\r\nef\r\n',
        },
      )
    }),
  )

  it.live('keeps insertion order for edits that start at the same offset, and refuses overlaps', () =>
    Effect.sync(() => {
      const inserts = [
        { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, newText: '1' },
        { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, newText: '2' },
      ]
      assert.deepStrictEqual(WorkspaceEdits.applyTextEdits('ab', inserts), { ok: true, text: '12ab' })
      assert.deepStrictEqual(
        WorkspaceEdits.applyTextEdits('abcdef', [
          { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, newText: 'X' },
          { range: { start: { line: 0, character: 2 }, end: { line: 0, character: 4 } }, newText: 'Y' },
        ]),
        { ok: false, reason: 'the server sent overlapping edits' },
      )
    }),
  )
})

describe('planWorkspaceEdit', () => {
  it.live('creates then edits an unopened file into one add with the edited content', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const created = yield* uriIn(path, 'src/a.ts')
      const plan = yield* planFor({
        files: {},
        edit: {
          documentChanges: [
            { kind: 'create', uri: created },
            {
              textDocument: { uri: created, version: null },
              edits: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, newText: 'hello\n' }],
            },
          ],
        },
      })
      assert.deepStrictEqual(plan.refused, [])
      assert.deepStrictEqual(plan.changes, [{ path: 'src/a.ts', action: 'add', movedTo: null, before: null, after: 'hello\n' }])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('plans an unversioned `changes` entry as an update of the file it names', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const target = yield* uriIn(path, 'src/a.ts')
      const plan = yield* planFor({
        files: { [path.join(root, 'src/a.ts')]: 'x\ny\n' },
        edit: { changes: { [target]: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, newText: 'X\n' }] } },
      })
      assert.deepStrictEqual(plan.refused, [])
      assert.deepStrictEqual(plan.changes, [{ path: 'src/a.ts', action: 'update', movedTo: null, before: 'x\ny\n', after: 'X\nx\ny\n' }])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('plans a rename as an update whose movedTo is the new path, leaving one change', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const from = yield* uriIn(path, 'src/a.ts')
      const to = yield* uriIn(path, 'src/b.ts')
      const plan = yield* planFor({
        files: { [path.join(root, 'src/a.ts')]: 'x\n' },
        edit: { documentChanges: [{ kind: 'rename', oldUri: from, newUri: to }] },
      })
      assert.deepStrictEqual(plan.refused, [])
      assert.deepStrictEqual(plan.changes, [{ path: 'src/a.ts', action: 'update', movedTo: 'src/b.ts', before: 'x\n', after: 'x\n' }])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('plans a delete as a delete that keeps the before text for the hash', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const target = yield* uriIn(path, 'src/a.ts')
      const plan = yield* planFor({
        files: { [path.join(root, 'src/a.ts')]: 'x\n' },
        edit: { documentChanges: [{ kind: 'delete', uri: target }] },
      })
      assert.deepStrictEqual(plan.refused, [])
      assert.deepStrictEqual(plan.changes, [{ path: 'src/a.ts', action: 'delete', movedTo: null, before: 'x\n', after: null }])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('refuses renaming onto an existing file', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const from = yield* uriIn(path, 'src/a.ts')
      const to = yield* uriIn(path, 'src/b.ts')
      const plan = yield* planFor({
        files: { [path.join(root, 'src/a.ts')]: 'x\n', [path.join(root, 'src/b.ts')]: 'y\n' },
        edit: { documentChanges: [{ kind: 'rename', oldUri: from, newUri: to }] },
      })
      assert.deepStrictEqual(plan.changes, [])
      assert.deepStrictEqual(plan.refused, [{ path: 'src/b.ts', reason: 'renaming onto an existing file is not supported' }])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('refuses an edit answered for a version notrecode did not send', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const target = yield* uriIn(path, 'src/a.ts')
      const plan = yield* planFor({
        files: { [path.join(root, 'src/a.ts')]: 'x\n' },
        versions: () => 1,
        edit: {
          documentChanges: [
            {
              textDocument: { uri: target, version: 2 },
              edits: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, newText: 'X' }],
            },
          ],
        },
      })
      assert.deepStrictEqual(plan.changes, [])
      assert.strictEqual(plan.refused.length, 1)
      assert.strictEqual(plan.refused[0]?.path, 'src/a.ts')
      assert.match(plan.refused[0]?.reason ?? '', /version 2, notrecode sent 1/u)
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('refuses a uri outside the workspace root', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const outside = yield* uriIn(path, '../escape.ts')
      const plan = yield* planFor({
        files: {},
        edit: {
          documentChanges: [
            { textDocument: { uri: outside }, edits: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, newText: 'x' }] },
          ],
        },
      })
      assert.deepStrictEqual(plan.changes, [])
      assert.deepStrictEqual(plan.refused, [{ path: null, reason: 'leaves the workspace root' }])
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})

/** Forty numbered lines, so a change at line 3 and one at line 30 are far apart. */
const fortyLines = (mutate: (line: number) => string) => Array.from({ length: 40 }, (_unused, index) => mutate(index + 1)).join('\n')

describe('hunks and diffs', () => {
  it.live('splits two distant changes into two hunks with GNU-style headers', () =>
    Effect.sync(() => {
      const before = `${fortyLines(line => `line ${line}`)}\n`
      const after = `${fortyLines(line => (line === 3 ? 'LINE 3' : line === 30 ? 'LINE 30' : `line ${line}`))}\n`
      const ops = WorkspaceEdits.lineOps(before, after)
      const split = WorkspaceEdits.hunks(ops)
      assert.strictEqual(split.length, 2)
      assert.deepStrictEqual(
        split.map(hunk => [hunk.oldStart, hunk.oldCount, hunk.newStart, hunk.newCount]),
        [
          [1, 6, 1, 6],
          [27, 7, 27, 7],
        ],
      )
      const { diff, additions, deletions } = WorkspaceEdits.unifiedDiff({ path: 'src/a.ts', action: 'update', movedTo: null, before, after })
      assert.strictEqual(additions, 2)
      assert.strictEqual(deletions, 2)
      assert.include(diff, '@@ -1,6 +1,6 @@')
      assert.include(diff, '@@ -27,7 +27,7 @@')
      assert.include(diff, '-line 3')
      assert.include(diff, '+LINE 30')
    }),
  )

  it.live('cuts a diff past maxLines and counts every addition and deletion', () =>
    Effect.sync(() => {
      const before = `${fortyLines(line => `line ${line}`)}\n`
      const after = `${fortyLines(line => `LINE ${line}`)}\n`
      const { diff, additions, deletions } = WorkspaceEdits.unifiedDiff({ path: 'src/a.ts', action: 'update', movedTo: null, before, after }, 10)
      assert.strictEqual(additions, 40)
      assert.strictEqual(deletions, 40)
      const lines = diff.split('\n')
      assert.strictEqual(lines.length, 11)
      assert.match(lines[10] ?? '', /^… \d+ more lines$/u)
    }),
  )
})

describe('checkExact', () => {
  const repeated = 'p\nq\nr\ns\nt\nu\nX\np\nq\nr\ns\nt\nu\n'
  const repeatedAfter = 'p\nq\nr\ns\nt\nu\nX\np\nq\nr\nN\ns\nt\nu\n'

  it.live('falls back to one full-file chunk when repeated context would apply the insert at the wrong site', () =>
    Effect.sync(() => {
      const change: FileChange = { path: 'src/a.ts', action: 'update', movedTo: null, before: repeated, after: repeatedAfter }
      // The hunk patch alone seeks the first "p q r s t u", so it writes N after the wrong `r`.
      assert.strictEqual(appliedOnce(change, new Set()), 'p\nq\nr\nN\ns\nt\nu\nX\np\nq\nr\ns\nt\nu\n')
      const exact = WorkspaceEdits.checkExact([change])
      assert.deepStrictEqual(exact.refused, [])
      assert.deepStrictEqual([...exact.fullFile], ['src/a.ts'])
      assert.strictEqual(appliedOnce(change, exact.fullFile), repeatedAfter)
    }),
  )

  it.live('refuses a CRLF file and a file with no final newline instead of normalizing them', () =>
    Effect.sync(() => {
      const crlf: FileChange = { path: 'src/a.ts', action: 'update', movedTo: null, before: 'a\r\nb\r\n', after: 'a\r\nB\r\n' }
      const noFinalNewline: FileChange = { path: 'src/b.ts', action: 'add', movedTo: null, before: null, after: 'x' }
      const exact = WorkspaceEdits.checkExact([crlf, noFinalNewline])
      assert.deepStrictEqual(
        exact.refused.map(refusal => refusal.path),
        ['src/a.ts', 'src/b.ts'],
      )
      for (const refusal of exact.refused) assert.match(refusal.reason, /CRLF line endings or no final newline/u)
    }),
  )

  it.live('accepts an add that ends with a newline and a pure move with no chunk', () =>
    Effect.sync(() => {
      const add: FileChange = { path: 'src/new.ts', action: 'add', movedTo: null, before: null, after: 'export const one = 1\n' }
      const move: FileChange = { path: 'src/a.ts', action: 'update', movedTo: 'src/b.ts', before: 'x\n', after: 'x\n' }
      const exact = WorkspaceEdits.checkExact([add, move])
      assert.deepStrictEqual(exact.refused, [])
      assert.strictEqual(exact.fullFile.size, 0)
      assert.strictEqual(appliedOnce(add, exact.fullFile), 'export const one = 1\n')
    }),
  )
})

describe('editHashOf', () => {
  const digestService = Digest.Digest.pipe(Effect.provide(Digest.layerWebCrypto))

  it.live('changes when one before text changes, and is stable over the same plan', () =>
    Effect.gen(function* () {
      const digest = yield* digestService
      const hashOf = (changes: ReadonlyArray<FileChange>) => WorkspaceEdits.editHashOf(changes, data => digest.digestHex(Digest.sha256, data))
      const change: FileChange = { path: 'src/a.ts', action: 'update', movedTo: null, before: 'a\n', after: 'b\n' }
      const first = yield* hashOf([change])
      assert.match(first, /^[0-9a-f]{64}$/u)
      assert.strictEqual(yield* hashOf([change]), first)
      assert.notStrictEqual(yield* hashOf([{ ...change, before: 'a \n' }]), first)
      assert.notStrictEqual(yield* hashOf([{ ...change, path: 'src/b.ts' }]), first)
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
