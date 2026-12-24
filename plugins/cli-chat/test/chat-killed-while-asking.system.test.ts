import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { checkout } from '@notrecode/cli-testing/checkout'
import { scratch } from '@notrecode/cli-testing/scratch'
import { Host } from '@notrecode/host'
import { Deferred, Effect, FileSystem, Path, Ref, Schedule, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

const Timeline = Schema.fromJsonString(
  Schema.Struct({
    run: Schema.Struct({ state: Schema.String }),
    entries: Schema.Array(Schema.Struct({ kind: Schema.String, status: Schema.String })),
  }),
)

const Shown = Schema.fromJsonString(Schema.Struct({ threadId: Schema.String }))
const Keeper = Schema.fromJsonString(Schema.Struct({ pid: Schema.Int, childPid: Schema.NullOr(Schema.Int) }))

const Inbox = Schema.fromJsonString(Schema.Struct({ items: Schema.Array(Schema.Struct({ runId: Schema.NullOr(Schema.String), kind: Schema.String })) }))

/**
 * Three real processes on one home: `notre serve`, a `notre chat --local` whose agent CLI asks before a Write, and the
 * command that answers. The chat is killed while it waits, so nobody holds the request any more; its CLI lives on under
 * its keeper. The server that was running all along must raise the request again once the lease lapsed, not at its next
 * start, and must leave the answer to a person. A fake `claude` (`fake-cli.mjs`) stands in for the official one.
 */
describe('a terminal killed while its turn waits for an approval', () => {
  it.live(
    'the running server shows the request again, once, and the answer finishes the turn',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const host = yield* Host
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const paths = yield* checkout
        const bin = path.join(dirs.root, 'bin')
        yield* fs.makeDirectory(bin, { recursive: true })
        const fake = path.join(paths.plugin('agent-runtimes'), 'test', 'fixtures', 'fake-cli.mjs')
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
        const notre = (args: ReadonlyArray<string>) =>
          spawner.spawn(
            ChildProcess.make(host.execPath, [paths.cliMain, ...args], { cwd: dirs.project, env, extendEnv: true, stdin: 'ignore', killSignal: 'SIGKILL' }),
          )
        const stdoutOf = (args: ReadonlyArray<string>) =>
          Effect.scoped(
            Effect.gen(function* () {
              const child = yield* notre(args)
              const [stdout] = yield* Effect.all([Stream.mkString(Stream.decodeText(child.stdout)), Stream.runDrain(child.stderr), child.exitCode], {
                concurrency: 'unbounded',
              })

              return stdout
            }),
          )

        // The keeper and its CLI outlive the server on purpose: the test ends them itself, once the server is gone.
        const keepers = path.join(dirs.home, 'agent-runtimes', 'keepers')
        yield* Effect.addFinalizer(() =>
          fs.readDirectory(keepers).pipe(
            Effect.flatMap(names =>
              Effect.forEach(
                names.filter(name => name.endsWith('.json')),
                name =>
                  fs.readFileString(path.join(keepers, name)).pipe(
                    Effect.flatMap(Schema.decodeUnknownEffect(Keeper)),
                    Effect.tap(({ childPid }) =>
                      childPid === null ? Effect.void : host.signalGroup({ pid: childPid, signal: 'SIGKILL' }).pipe(Effect.ignore),
                    ),
                    Effect.tap(({ pid }) => host.signal({ pid, signal: 'SIGKILL' })),
                    Effect.ignore,
                  ),
                { discard: true },
              ),
            ),
            Effect.ignore,
          ),
        )

        const serve = yield* notre(['serve', '--no-hot', '--port', '0'])
        const listening = yield* Deferred.make<void>()
        yield* serve.stdout.pipe(
          Stream.decodeText(),
          Stream.splitLines,
          Stream.runForEach(line => (line.startsWith('http') ? Deferred.succeed(listening, undefined) : Effect.void)),
          Effect.forkScoped,
        )
        yield* serve.stderr.pipe(Stream.runDrain, Effect.forkScoped)
        yield* Deferred.await(listening).pipe(Effect.timeout('60 seconds'))

        const chat = yield* notre(['chat', 'new', 'write hello', '--agent', 'claude-code', '--local'])
        const output = yield* Ref.make('')
        const append = (text: string) => Ref.update(output, current => current + text)
        yield* chat.stdout.pipe(Stream.decodeText(), Stream.runForEach(append), Effect.forkScoped)
        yield* chat.stderr.pipe(Stream.decodeText(), Stream.runForEach(append), Effect.forkScoped)
        const runId = yield* Effect.map(Ref.get(output), text => /notre runs approve ([0-9a-f-]{36}) --yes/u.exec(text)?.[1]).pipe(
          Effect.repeat({ schedule: Schedule.spaced('50 millis'), until: id => id !== undefined }),
          Effect.flatMap(id => (id === undefined ? Effect.die(new Error('the chat never named its run')) : Effect.succeed(id))),
          Effect.timeout('60 seconds'),
        )

        const timeline = stdoutOf(['runs', 'timeline', runId, '--json']).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Timeline)))
        const requests = (seen: typeof Timeline.Type) => seen.entries.filter(entry => entry.kind === 'approval').length
        const until = (what: string, done: (seen: typeof Timeline.Type) => boolean) =>
          Effect.gen(function* () {
            const last = yield* Ref.make<typeof Timeline.Type | undefined>(undefined)
            return yield* timeline.pipe(
              Effect.tap(seen => Ref.set(last, seen)),
              Effect.repeat({ schedule: Schedule.spaced('500 millis'), until: done }),
              Effect.timeoutOrElse({
                duration: '60 seconds',
                orElse: () => Effect.flatMap(Ref.get(last), seen => Effect.die(new Error(`${what}; last seen: ${JSON.stringify(seen)}`))),
              }),
            )
          })

        const asked = yield* timeline
        assert.deepStrictEqual([asked.run.state, requests(asked)], ['waitingApproval', 1], 'the terminal showed the request')
        yield* chat.kill({ killSignal: 'SIGKILL' })

        // The dead terminal's lease lapses first (15 s), then the running server takes the run and raises the request.
        const again = yield* until('the running server never showed the request again', seen => seen.run.state === 'waitingApproval' && requests(seen) > 1)
        assert.strictEqual(requests(again), 2, 'one request from the terminal, one from the server')
        const inbox = yield* stdoutOf(['inbox', 'list', '--view', 'needs-you', '--json']).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Inbox)))
        assert.deepStrictEqual(
          inbox.items.filter(item => item.runId === runId).map(item => item.kind),
          ['needsApproval'],
          'the inbox holds the request once',
        )

        yield* stdoutOf(['runs', 'approve', runId, '--yes'])
        const done = yield* until('the answer never finished the turn', seen => seen.run.state === 'completed' || seen.run.state === 'failed')
        assert.strictEqual(done.run.state, 'completed', JSON.stringify(done))
        assert.strictEqual(requests(done), 2, 'the server raised the request once and did not ask again after the answer')
        const { threadId } = yield* stdoutOf(['runs', 'show', runId, '--json']).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Shown)))
        assert.include(yield* stdoutOf(['threads', 'messages', threadId]), 'permission:allow', 'the CLI that asked under the killed terminal got the answer')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // A serve, a chat and several short commands from sources, plus the 15 s lease of a killed process.
    240_000,
  )
})
