import * as NodeServices from '@effect/platform-node/NodeServices'
import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, it } from '@effect/vitest'
import { agentRun } from '@maocode/agent-loop'
import { messagesSend, threadsCreate } from '@maocode/threads/contracts'
import { connect } from '@maocode/transport/client'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Deferred, Effect, FileSystem, Path, Queue, Stream } from 'effect'
import { scratch } from './harness.ts'

/**
 * G3 on the CLI (`plans/work/turns-survive-cli.md`): a turn driven by `mao serve` keeps running while its clients come and
 * go, and `mao chat --follow` — a second `mao` process on the same home — attaches to it from a cursor, replays the line
 * it missed once, and streams the rest of the turn live, then names the cursor the next attach can use.
 *
 * The turn blocks in a tool reading a FIFO, so it keeps running for exactly as long as the test says. Writing the FIFO
 * releases it: no sleep, no poll, and the follower's first line is its own proof that the subscription exists.
 */

const main = new URL('../src/main.ts', import.meta.url)

/** The command's stdout lines, until one contains `needle`, which is included in what comes back. */
const linesUntil = (lines: Queue.Queue<string>, needle: string) =>
  Effect.gen(function* () {
    const seen: Array<string> = []
    // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- stdout arrives one line at a time
    while (seen.length === 0 || !(seen.at(-1) ?? '').includes(needle)) seen.push(yield* Queue.take(lines))
    return seen
  })

describe('attaching to a turn another process is driving', () => {
  it.live(
    '`mao chat --follow` replays the line it missed once, then streams the turn to its end and prints its cursor',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const entry = yield* path.fromFileUrl(main)
        const gate = path.join(dirs.project, 'gate')
        // A FIFO makes the gate: a tool that opens it for reading blocks until the test opens it for writing.
        const fifo = yield* spawner.spawn(ChildProcess.make('mkfifo', [gate]))
        assert.strictEqual(Number(yield* fifo.exitCode), 0)
        const script = path.join(dirs.project, 'turns.json')
        yield* fs.writeFileString(
          script,
          JSON.stringify([{ text: ['before the gate '], toolCalls: [{ name: 'fs_read', params: { path: 'gate' } }] }, { text: ['after the gate'] }]),
        )
        yield* fs.writeFileString(
          path.join(dirs.home, 'config.json'),
          JSON.stringify({
            server: { tokens: [{ token: 'secret:ME', participant: { id: 'me', kind: 'human' } }], expose: ['@default', '@ui', 'agent.run'] },
          }),
        )
        const env = { MAOCODE_HOME: dirs.home, MAOCODE_PROJECT: dirs.project, MAOCODE_SECRET_ME: 'me-token', MAOCODE_SCRIPTED_MODEL: script }
        const mao = (args: ReadonlyArray<string>) =>
          spawner.spawn(ChildProcess.make(process.execPath, [entry, ...args], { env, extendEnv: true, killSignal: 'SIGKILL' }))
        const stdoutLines = (child: ChildProcessSpawner.ChildProcessHandle) =>
          Effect.gen(function* () {
            const lines = yield* Queue.unbounded<string>()
            yield* Effect.forkScoped(
              child.stdout.pipe(
                Stream.decodeText,
                Stream.splitLines,
                Stream.runForEach(line => Queue.offer(lines, line)),
              ),
            )
            return lines
          })

        const serve = yield* mao(['serve', '--port', '0'])
        const wsUrl = yield* Deferred.make<string>()
        yield* Effect.forkScoped(
          serve.stdout.pipe(
            Stream.decodeText,
            Stream.splitLines,
            Stream.runForEach(line => (line.startsWith('ws://') ? Deferred.succeed(wsUrl, line) : Effect.void)),
          ),
        )
        const client = yield* connect(yield* Deferred.await(wsUrl), { token: 'me-token' }).pipe(Effect.provide(NodeSocket.layerWebSocketConstructor))
        const thread = yield* client.invoke(threadsCreate, { title: 'attach' })
        yield* client.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'Read the gate' }] })
        yield* client.invoke(agentRun, { threadId: thread.id, wait: false })

        // A client that was not there when the turn started: it reads the durable log from the beginning, then follows.
        const follower = yield* mao(['chat', thread.id, '--follow', '--after', '0'])
        const lines = yield* stdoutLines(follower)
        const before = yield* linesUntil(lines, 'before the gate')
        assert.strictEqual(before.filter(line => line.includes('before the gate')).length, 1, 'the streamed prefix arrives once')

        // The turn is still where it was when the follower attached: now open the gate, and the rest streams to it live.
        yield* Effect.forkScoped(Effect.orDie(fs.writeFileString(gate, 'released\n')))
        const seen = [...before, ...(yield* linesUntil(lines, 'after the gate'))]
        assert.strictEqual(Number(yield* follower.exitCode), 0, 'the follower ends with the turn')
        assert.strictEqual(seen.filter(line => line.includes('before the gate')).length, 1, 'and it is not replayed twice')
        assert.strictEqual(seen.filter(line => line.includes('after the gate')).length, 1, 'the live tail has no duplicate either')

        // The next attach can name where this one stopped: the last delivery's cursor, printed to copy and paste. stderr
        // is read after the exit above, so nothing races the line's write.
        const stderr = yield* Stream.mkString(Stream.decodeText(follower.stderr))
        const cursor = /resume with --after (\d+)/.exec(stderr)?.[1]
        assert.isDefined(cursor, `it printed the cursor to resume from: ${stderr}`)
        assert.isTrue(Number(cursor) > 0, 'and that cursor is a real bus offset, not the one it started from')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Three `mao` processes from source on one SQLite home (~1 s each to boot), plus a turn.
    60_000,
  )
})
