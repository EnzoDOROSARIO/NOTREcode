import { assert, describe, it } from '@effect/vitest'
import { Host } from '@maocode/host'
import { runsList } from '@maocode/runs/contracts'
import { Cause, Effect, FileSystem, Option, Path, Queue, Ref, Schedule, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { scratch } from './harness.ts'
import { cli, daemonKnobs, dial, eventually, killDaemons, platform, readServer, spawnDaemon, ws } from './shared-server.ts'

/**
 * The REPL's first message on a subscription CLI agent answers, over the shared server a terminal attaches to.
 *
 * `mao` on a terminal is the REPL as a thin client (`cli.sharedServer` defaults to `auto`), so the turn runs in the
 * daemon's project runtime, not in the terminal's process. That credential is the person at this keyboard: a token the
 * daemon mints for itself into the home's slot (mode 0600). When the project app handed the kernel an ordinary session
 * instead of the owner's own, `callerRootedAtOwner` was false for every call a terminal made, and `runs.start` refused
 * the external-agent kind (owner-only) that a turn on a subscription CLI starts. `agent.run` had already answered with
 * its run id, the refusal was only a daemon warning, and the REPL waited for a run that never got a journal: `[thread …]`,
 * no run row, no error, forever (qa 2026-12-09 finding 1). `--model offline/default` looked fine only because `agent.turn`
 * is not owner-only. `mao chat` looked fine because it runs the turn in its own process, as the local owner.
 *
 * A fake `claude` first on PATH stands in for the official CLI (`plugins/agent-runtimes/test/fixtures/fake-cli.mjs`), so
 * the test spends no subscription and needs no login.
 */

/** The prompt a subscription CLI turn sends: the stub answers it with `done` on its own line. */
const sayHi = 'say hi to the stub'

/** A scratch home whose `mao` runs subscription CLI agents, with a fake `claude` first on PATH. */
const scratchWithFakeCli = (dirs: { readonly root: string; readonly home: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const host = yield* Host
    const bin = path.join(dirs.root, 'bin')
    yield* fs.makeDirectory(bin, { recursive: true })
    const fake = yield* path.fromFileUrl(new URL('../../../plugins/agent-runtimes/test/fixtures/fake-cli.mjs', import.meta.url))
    const shim = path.join(bin, 'claude')
    yield* fs.writeFileString(shim, `#!/bin/sh\nexec '${host.execPath}' '${fake}' "$@"\n`)
    yield* fs.chmod(shim, 0o755)
    // A stub CLI needs no maocode MCP server beside it, and this test reads only its answer.
    yield* fs.writeFileString(
      path.join(dirs.home, 'config.json'),
      JSON.stringify({
        approvals: { mode: 'full-access' },
        plugins: { builtin: { 'agent-runtimes': { enabled: true, config: { mcpGateway: false } } } },
      }),
    )
    return { bin, env: { PATH: `${bin}:${globalThis.process?.env.PATH ?? ''}` } }
  })

/** One `mao repl` in line mode (piped stdin): a queue for the lines a person would type, and one text of both streams. */
const repl = (options: { readonly project: string; readonly env: Readonly<Record<string, string>> }) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const node = globalThis.process?.execPath ?? 'node'
    const handle = yield* spawner.spawn(
      // `--agent`: the turn that hangs is a subscription CLI's, and the default agent in a scratch home is the native one.
      ChildProcess.make(node, [cli, 'repl', '--agent', 'claude-code'], {
        cwd: options.project,
        env: options.env,
        extendEnv: true,
        stdin: 'pipe',
        killSignal: 'SIGKILL',
      }),
    )
    const lines = yield* Queue.unbounded<string, Cause.Done>()
    const output = yield* Ref.make('')
    const append = (text: string) => Ref.update(output, current => current + text)
    yield* Stream.fromQueue(lines).pipe(Stream.encodeText, Stream.run(handle.stdin), Effect.forkScoped)
    yield* handle.stdout.pipe(Stream.decodeText(), Stream.runForEach(append), Effect.forkScoped)
    yield* handle.stderr.pipe(Stream.decodeText(), Stream.runForEach(append), Effect.forkScoped)
    return { handle, lines, text: () => Ref.get(output) }
  })

describe('mao repl, first message, subscription CLI agent', () => {
  it.live(
    'the answer streams back through the shared server the terminal attaches to',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const fake = yield* scratchWithFakeCli(dirs)
        const env = { MAOCODE_HOME: dirs.home, HOME: dirs.home, ...daemonKnobs, ...fake.env }
        // The daemon first, and its project booted before the terminal dials it: a first attach that outran the client's
        // dial timeout would run the REPL in-process, which answers without ever reaching the credential this test is about.
        const daemon = yield* spawnDaemon({ home: dirs.home, env, stdin: 'ignore' })
        const daemonLog = yield* Ref.make('')
        const keep = (text: string) => Ref.update(daemonLog, current => (current + text).slice(-8_000))
        yield* daemon.stdout.pipe(Stream.decodeText(), Stream.runForEach(keep), Effect.forkScoped)
        yield* daemon.stderr.pipe(Stream.decodeText(), Stream.runForEach(keep), Effect.forkScoped)
        yield* Effect.addFinalizer(() =>
          Effect.gen(function* () {
            const slot = yield* readServer(dirs.home).pipe(Effect.orElseSucceed(() => undefined))
            // The daemon this test started, by the pid its own slot names: never another process.
            if (slot !== undefined) yield* killDaemons([slot.file.pid])
            yield* daemon.kill({ killSignal: 'SIGKILL' }).pipe(Effect.ignore, Effect.timeoutOption('10 seconds'))
          }).pipe(Effect.orElseSucceed(() => undefined)),
        )
        const slot = yield* eventually(readServer(dirs.home), 'the daemon to publish its slot', '60 seconds')
        const token = (yield* fs.readFileString(path.join(slot.directory, 'token'))).trim()

        const terminal = yield* repl({ project: dirs.project, env: { ...env, MAOCODE_SHARED_SERVER: 'auto' } })
        yield* Effect.addFinalizer(() =>
          Effect.gen(function* () {
            yield* Queue.end(terminal.lines).pipe(Effect.ignore)
            yield* terminal.handle.kill({ killSignal: 'SIGKILL' }).pipe(Effect.ignore, Effect.timeoutOption('10 seconds'))
          }).pipe(Effect.orElseSucceed(() => undefined)),
        )

        yield* Queue.offer(terminal.lines, `${sayHi}\n`)
        // The id-prefixed prompt is the turn's end: line mode draws it again only once `turns.run` returned, so this waits
        // for the answer instead of for the thread the REPL prints first.
        const answered = yield* Effect.map(terminal.text(), text => (/mao [0-9a-f]{8} › /u.test(text) ? text : undefined)).pipe(
          Effect.repeat({ schedule: Schedule.spaced('50 millis'), until: (text): text is string => text !== undefined }),
          Effect.timeoutOption('120 seconds'),
        )
        if (Option.isNone(answered) || answered.value === undefined) {
          const log = yield* fs.readFileString(path.join(slot.directory, 'server.log')).pipe(Effect.orElseSucceed(() => '(no server.log)'))
          const runs = yield* Effect.scoped(
            Effect.gen(function* () {
              const client = yield* dial(ws(slot.file, dirs.project), token)
              return yield* client.invoke(runsList, { limit: 5 })
            }),
          ).pipe(Effect.orElseSucceed(() => []))
          return yield* Effect.die(
            new Error(
              [
                'the REPL never answered its first message on the external agent',
                `terminal:\n${yield* terminal.text()}`,
                `daemon log:\n${log}`,
                `daemon output:\n${yield* Ref.get(daemonLog)}`,
                `runs: ${JSON.stringify(runs.map(run => [run.kind, run.state]))}`,
                `keepers: ${JSON.stringify(yield* fs.readDirectory(path.join(dirs.home, 'agent-runtimes', 'keepers')).pipe(Effect.orElseSucceed(() => [])))}`,
              ].join('\n'),
            ),
          )
        }
        const screen = answered.value
        assert.match(screen, /\[thread [0-9a-f]{8}-/u, 'the first message opens a thread')
        assert.notInclude(screen, 'shared server unavailable', 'the turn ran on the shared server, not in a fallback process')
        assert.include(screen, 'done', 'the stub CLI answered the turn')
        assert.notInclude(screen, 'the turn failed', 'the turn started and completed')

        // The run the turn started is the external CLI's, and it completed: what a refused `runs.start` never records.
        const runs = yield* Effect.scoped(
          Effect.gen(function* () {
            const client = yield* dial(ws(slot.file, dirs.project), token)
            return yield* client.invoke(runsList, { limit: 5 })
          }),
        )
        const run = runs.find(candidate => candidate.kind === 'agent.external.claude-code')
        assert.strictEqual(run?.kind, 'agent.external.claude-code', 'a subscription CLI turn ran')
        assert.strictEqual(run?.state, 'completed', 'the turn completed')

        // Nothing outlives its owner: the CLI turn's keeper removed its record and exited with the CLI.
        const keepers = path.join(dirs.home, 'agent-runtimes', 'keepers')
        const empty = yield* eventually(
          Effect.map(fs.readDirectory(keepers).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => [])), names => (names.length === 0 ? names : undefined)),
          'the keeper of a finished turn to exit',
          '30 seconds',
        )
        assert.isEmpty(empty)
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // Two process boots (a daemon and a terminal) plus one CLI turn, on a host a batch shares.
    240_000,
  )
})
