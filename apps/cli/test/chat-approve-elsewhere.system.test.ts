import { assert, describe, it } from '@effect/vitest'
import { Host } from '@notrecode/host'
import { Effect, FileSystem, Path, Ref, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { scratch } from '@notrecode/cli-testing/scratch'
import { cli, eventually, platform } from './shared-server.ts'

/**
 * qs-2026-12-11 row 3: `notre chat new` on a pipe, in the mode that asks, with a subscription CLI that asks before a
 * Write. The CLI's answer goes through the drive in that `notre chat` process, so it printed `notre runs approve <run> --yes`
 * and exited 1, its drive ended, and the printed command found a run that had already failed ("the process that asked
 * for this approval ended before anyone answered"). Now the process keeps the turn and waits, and the approval given
 * from a second process reaches the CLI that asked. A fake `claude` (`fake-cli.mjs`) stands in for the official one.
 */
describe('notre chat on a pipe, a subscription CLI asking before a Write', () => {
  it.live(
    'waits for `notre runs approve` from another process, then finishes the turn with that answer',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const host = yield* Host
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const bin = path.join(dirs.root, 'bin')
        yield* fs.makeDirectory(bin, { recursive: true })
        const fake = yield* path.fromFileUrl(new URL('../../../plugins/agent-runtimes/test/fixtures/fake-cli.mjs', import.meta.url))
        yield* fs.writeFileString(path.join(bin, 'claude'), `#!/bin/sh\nexec '${host.execPath}' '${fake}' "$@"\n`)
        yield* fs.chmod(path.join(bin, 'claude'), 0o755)
        yield* fs.writeFileString(
          path.join(dirs.home, 'config.json'),
          JSON.stringify({ approvals: { mode: 'ask' }, plugins: { builtin: { 'agent-runtimes': { enabled: true, config: { mcpGateway: false } } } } }),
        )
        const env = {
          NOTRECODE_HOME: dirs.home,
          HOME: dirs.home,
          NOTRECODE_SHARED_SERVER: 'off',
          PATH: `${bin}:${globalThis.process?.env.PATH ?? ''}`,
        }
        const node = globalThis.process?.execPath ?? 'node'
        const notre = (args: ReadonlyArray<string>) =>
          spawner.spawn(ChildProcess.make(node, [cli, ...args], { cwd: dirs.project, env, extendEnv: true, stdin: 'ignore', killSignal: 'SIGKILL' }))

        const chat = yield* notre(['chat', 'new', 'write hello', '--agent', 'claude-code'])
        const output = yield* Ref.make('')
        const append = (text: string) => Ref.update(output, current => current + text)
        yield* chat.stdout.pipe(Stream.decodeText(), Stream.runForEach(append), Effect.forkScoped)
        yield* chat.stderr.pipe(Stream.decodeText(), Stream.runForEach(append), Effect.forkScoped)

        const runId = yield* eventually(
          Effect.map(Ref.get(output), text => /notre runs approve ([0-9a-f-]{36}) --yes/u.exec(text)?.[1]),
          'the turn to print the command that approves it',
          '90 seconds',
        )
        const approve = yield* notre(['runs', 'approve', runId, '--yes'])
        assert.strictEqual(yield* approve.exitCode, 0, 'the second process recorded the approval')

        const exit = yield* chat.exitCode
        const text = yield* Ref.get(output)
        assert.strictEqual(exit, 0, `the turn finished on the answer given elsewhere:\n${text}`)
        assert.include(text, 'permission:allow', 'the CLI that asked got allow on its stdin')
        assert.notInclude(text, 'stdin is not a terminal', 'the live wait is not refused on a pipe')
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // Two `notre` boots from sources (the turn and the approval) and one fake CLI turn, on a host a batch shares.
    180_000,
  )
})
