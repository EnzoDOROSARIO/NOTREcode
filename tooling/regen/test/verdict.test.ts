import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { verdictOf } from '../verdict.ts'

/** The two files `--check` kept reporting stale on rsynced copies: both are owned by a generator that boots the registry. */
const bootGenerated = ['packages/sdk/src/generated/operations.ts', 'apps/cli/src/exposed/builtin-operations.gen.ts'] as const

/** A copy of this checkout's generated files at a path with no `.git` and no `.jj`, the way an rsync leaves one. */
const copiedTree = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const checkout = path.resolve(import.meta.dirname, '..', '..', '..')
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-regen-novcs-' })
  for (const file of bootGenerated) {
    yield* fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true })
    yield* fs.copyFile(path.join(checkout, file), path.join(root, file))
  }

  return { fs, path, root }
})

describe('the verdict of one regen check', () => {
  it.live('names a copy whose check could not run as failed, not as stale generated files', () =>
    Effect.gen(function* () {
      const { fs, path, root } = yield* copiedTree
      // What a copy without `node_modules` looks like: the generator exits before it compares anything.
      const broken = verdictOf({
        code: 1,
        output: "Cannot find package 'effect' imported from packages/sdk/src/bin/sdk-gen.ts",
        conflicted: [],
        paths: [...bootGenerated],
      })
      assert.deepInclude(broken, { kind: 'failed', paths: [] })
      assert.include(broken?.output ?? '', 'Cannot find package')
      // The same answer with and without VCS metadata present: the verdict reads the tree and the run, nothing else.
      yield* fs.makeDirectory(path.join(root, '.git'))
      yield* fs.makeDirectory(path.join(root, '.jj'))
      assert.deepStrictEqual(verdictOf({ code: 1, output: 'x', conflicted: [], paths: [...bootGenerated] }), { kind: 'failed', paths: [], output: 'x' })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it('calls a check stale, naming only the files the generator named, when its own output says so', () => {
    const verdict = (output: string) => verdictOf({ code: 1, output, conflicted: [], paths: [...bootGenerated] })
    const [sdk, exposed] = bootGenerated
    // sdk-gen prints the path under the root it was given; the hint line names no file.
    assert.deepInclude(verdict(`UsageError: /scratch/${sdk} is stale\nRun pnpm run sdk:gen and commit the result.`), { kind: 'stale', paths: [sdk] })
    assert.deepInclude(verdict(`SnapshotStale: ${sdk} and ${exposed} are stale.`), { kind: 'stale', paths: [sdk, exposed] })
    assert.deepInclude(verdict(`DocsFailed: stale: ${exposed}`), { kind: 'stale', paths: [exposed] })
    // Naming a file is not calling it stale, and neither is calling another generator's file stale.
    assert.deepInclude(verdict(`SyntaxError: unexpected token in ${sdk}`), { kind: 'failed', paths: [] })
    assert.deepInclude(verdict('research/README.md is stale.'), { kind: 'failed', paths: [] })
  })

  it.live('calls a check current only when it ran and every owned file is clean in the copy', () =>
    Effect.gen(function* () {
      const { fs, path, root } = yield* copiedTree
      for (const file of bootGenerated) assert.isTrue(yield* fs.exists(path.join(root, file)), file)
      // No `.git`/`.jj` was ever created here: a check that ran and printed nothing about these files is current.
      const current = verdictOf({ code: 0, output: 'packages/sdk/src/generated/operations.ts is current', conflicted: [], paths: [...bootGenerated] })
      assert.isUndefined(current)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('calls a check stale, naming the owned files, only when it ran and one still holds conflict markers', () =>
    Effect.gen(function* () {
      const { fs, path, root } = yield* copiedTree
      const conflicted = path.relative(root, path.join(root, bootGenerated[0]))
      yield* fs.writeFileString(path.join(root, bootGenerated[0]), '<<<<<<< Conflict 1 of 1\n%%%%%%% side #1\n')
      const stale = verdictOf({ code: 0, output: '', conflicted: [conflicted], paths: [conflicted] })
      assert.deepInclude(stale, { kind: 'stale', paths: [conflicted] })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
