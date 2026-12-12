import { assert, describe, it } from '@effect/vitest'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { makeJj } from '../src/jj.ts'

/**
 * The capture reads: a checkpoint records the working copy once and reads both ids from that snapshot. Three `jj` commands
 * read one line each before this, and each one that snapshotted wrote its own operation on the repository lock — the cost
 * the owner measured on 2026-12-07 (a panel at 5.9 s, 0.44 s once reads stopped snapshotting).
 *
 * The evidence is the arguments `jj` actually receives: a shim beside it appends each call to a file and then runs the
 * installed binary, so this counts real invocations against a real repository, never a mock.
 */

/** The absolute path of an installed binary, found on `PATH` without a shell. */
const executable = (name: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    for (const directory of (globalThis.process.env['PATH'] ?? '').split(':')) {
      if (directory.length === 0) continue
      const candidate = path.join(directory, name)
      if (yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false))) return candidate
    }
    return yield* Effect.die(new Error(`${name} is not installed on PATH`))
  }).pipe(Effect.provide(NodeServices.layer))

/** JJ has no identity on a fresh machine; the child gets one, and no user config can change what it records. */
const environment = { JJ_USER: 'Notrecode Test', JJ_EMAIL: 'test@notrecode.local', JJ_CONFIG: '/dev/null' }

/** Repository setup through the installed binary: only the adapter's own calls go through the shim. */
const run = (command: string, args: ReadonlyArray<string>, cwd: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(ChildProcess.make(command, args, { cwd, env: environment, extendEnv: true, stdin: 'ignore' }))
      yield* Effect.all([Stream.runDrain(handle.stdout), Stream.runDrain(handle.stderr)], { concurrency: 'unbounded' })
      const exitCode = Number(yield* handle.exitCode)
      if (exitCode !== 0) return yield* Effect.die(new Error(`jj ${args.join(' ')} exited ${exitCode}`))
    }),
  )

/** One call per line, arguments separated by a unit separator so a template with spaces stays one argument. */
const argumentLines = (log: string) =>
  log
    .split('\n')
    .filter(line => line.length > 0)
    .map(line => line.split('\u001f').filter(argument => argument.length > 0))

describe('checkpoints jj adapter', () => {
  it.live(
    'a capture records the working copy once, reads both ids from that snapshot, and still sees an unrecorded edit',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const real = yield* executable('jj')
        const sh = yield* executable('sh')
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-checkpoint-jj-' })
        const bench = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-checkpoint-shim-' })
        const calls = path.join(bench, 'calls')
        const shim = path.join(bench, 'jj')
        yield* fs.writeFileString(
          shim,
          [
            `#!${sh}`,
            `for argument in "$@"; do printf '%s\\037' "$argument" >> '${calls}'; done`,
            `printf '\\n' >> '${calls}'`,
            `exec '${real}' "$@"`,
            '',
          ].join('\n'),
        )
        yield* fs.chmod(shim, 0o755)
        const jj = yield* makeJj({ command: shim, environment })
        yield* run(real, ['git', 'init'], root)
        yield* fs.writeFileString(path.join(root, 'README.md'), 'base\n')
        yield* run(real, ['describe', '-m', 'base'], root)
        const before = yield* jj.state(root)
        // An editor writes, never telling jj: the capture is what records it.
        yield* fs.writeFileString(path.join(root, 'draft.txt'), 'unsaved work\n')
        yield* fs.writeFileString(calls, '')
        const recorded = yield* jj.state(root)

        assert.deepStrictEqual(
          argumentLines(yield* fs.readFileString(calls)),
          [
            ['--no-pager', '--color=never', 'op', 'log', '-n1', '--no-graph', '-T', 'id'],
            ['--no-pager', '--color=never', '--ignore-working-copy', 'log', '--no-graph', '-r', '@', '-T', 'change_id ++ "\\t" ++ commit_id'],
          ],
          'one snapshotting call and one read of it, with the scripted flags on both',
        )
        assert.notStrictEqual(recorded.commitId, before.commitId, 'the capture recorded the new edit')
        assert.strictEqual(recorded.changeId, before.changeId, 'a change id survives the snapshot')
        assert.deepStrictEqual(
          yield* jj.diff(root, before.commitId),
          [{ path: 'draft.txt', change: 'added' }],
          'and the recorded edit is what a rewind would undo',
        )
      }).pipe(Effect.provide(NodeServices.layer)),
    30_000,
  )
})
