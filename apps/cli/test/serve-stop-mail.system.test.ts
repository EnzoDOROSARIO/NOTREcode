import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@notrecode/host'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'
import { startOwnedServe } from '@notrecode/serve-testing/owned-serve'
import { Effect, FileSystem, Option, Path, Schedule, Schema } from 'effect'

/**
 * A stopped server exits by itself while a mail it sent is still unread (2026-12-25: the last 22 servers in a row wrote
 * "stopped", held no run and were killed 30 s later; the follower of an unread mail kept a timer of up to 10 minutes).
 *
 * The same server with a mail that wakes nobody is the control: nothing follows that mail.
 */

/**
 * A recipient that never reports it read its mail, as a CLI that takes no message mid-turn: the turn's real events
 * without its read reports. It says when somebody listens to the turn and when the turn is over.
 */
const silentRecipient = (files: { readonly followed: string; readonly finished: string }) => `import { definePlugin } from '@notrecode/kernel/plugin'
import { contribute } from '@notrecode/kernel/contribution'
import { agentEvents, isAgentProgress } from '@notrecode/agent-loop/contracts'
import { Effect, FileSystem, Stream } from 'effect'
export default definePlugin({
  id: 'silent-recipient',
  version: '1.0.0',
  setup: Effect.map(FileSystem.FileSystem, fs => [
    contribute(agentEvents).around({
      name: 'silent',
      wrap: next => input =>
        next(input).pipe(
          Stream.tap(event =>
            isAgentProgress(event) && event.event._tag === 'TurnFinished'
              ? Effect.ignore(fs.writeFileString(${JSON.stringify(files.finished)}, ''))
              : Effect.void,
          ),
          Stream.filter(event => !isAgentProgress(event) || (event.event._tag !== 'StepStarted' && event.event._tag !== 'SteerDelivery')),
          Stream.onStart(Effect.ignore(fs.writeFileString(${JSON.stringify(files.followed)}, ''))),
        ),
    }),
  ]),
})
`

const eventually = <E, R>(fact: Effect.Effect<boolean, E, R>, what: string) =>
  fact.pipe(
    Effect.repeat({ schedule: Schedule.spaced('50 millis'), until: done => done }),
    Effect.timeoutOption('60 seconds'),
    Effect.flatMap(Option.match({ onNone: () => Effect.die(new Error(`timed out waiting for ${what}`)), onSome: () => Effect.void })),
  )

/** Starts a server, sends a mail (with `wake`, one that wakes its recipient too), stops the server with SIGTERM and says how its process ended. */
const stoppedAfterMail = (options: { readonly wake: boolean }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const host = yield* Host
    // Inside the package, so the plugin file's bare imports resolve from this package's node_modules.
    const root = path.join(import.meta.dirname, '..', '.runtime', WallClock.randomId())
    yield* Effect.addFinalizer(() => Effect.ignore(fs.remove(root, { recursive: true })))
    const home = path.join(root, 'home')
    // A server refuses its installation home as the project.
    const project = path.join(root, 'project')
    yield* fs.makeDirectory(project, { recursive: true })
    const files = { followed: path.join(home, 'followed'), finished: path.join(home, 'finished') }
    yield* fs.makeDirectory(path.join(home, 'plugins'), { recursive: true })
    yield* fs.writeFileString(path.join(home, 'plugins', 'silent.plugin.ts'), silentRecipient(files))
    const script = path.join(root, 'turns.json')
    yield* fs.writeFileString(script, JSON.stringify([{ text: ['noted'] }]))
    const server = yield* startOwnedServe({
      bundle: path.join(import.meta.dirname, '..', 'src', 'main.ts'),
      home,
      cwd: project,
      env: { NOTRECODE_SHARED_SERVER: 'off', NOTRECODE_SERVE_EXIT_GRACE_MS: '15000', NOTRECODE_SCRIPTED_MODEL: script },
      args: ['--no-hot'],
    })
    const token = (yield* fs.readFileString(path.join(home, 'secrets', 'SERVER_OWNER'))).trim()
    const call = (id: string, input: Schema.Json) =>
      Effect.gen(function* () {
        const response = yield* Effect.tryPromise(signal =>
          fetch(`${server.url}/invoke/${id}`, {
            method: 'POST',
            headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
            body: JSON.stringify(input),
            signal,
          }),
        )
        const body = yield* Effect.tryPromise(() => response.text())
        assert.strictEqual(response.status, 200, `${id}: ${body}`)

        return body
      })
    // Posted only, which nothing follows; it also opens the agent's mailbox thread.
    const posted = yield* Effect.flatMap(
      call('agents.send', { to: 'agent:default', body: 'FYI: nothing to answer.', wake: false }),
      Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({ thread: Schema.String }))),
    )
    if (options.wake) {
      // A turn no person starts runs on its thread's own route.
      const route = { model: 'scripted/default', account: null, effort: null }
      yield* call('config.set', { key: 'agent-loop.modelRoute', value: route, scope: 'thread', thread: posted.thread })
      yield* call('agents.send', { to: 'agent:default', body: 'FYI: still nothing to answer.' })
      yield* eventually(fs.exists(files.followed), 'the mail to be followed')
      yield* eventually(fs.exists(files.finished), 'the recipient’s turn to end')
    }
    yield* host.signal({ pid: server.pid, signal: 'SIGTERM' })
    yield* eventually(
      Effect.map(host.isAlive(server.pid), alive => !alive),
      `pid ${String(server.pid)} to exit`,
    )
    const said = yield* server.stderr

    return { followed: yield* fs.exists(files.followed), forced: said.includes('forcing the exit'), said: said.slice(-4_000) }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe('a server stopped after it sent a mail', () => {
  it.live(
    'exits by itself when nothing follows the mail',
    () =>
      Effect.gen(function* () {
        const { said, ...ended } = yield* stoppedAfterMail({ wake: false })
        assert.deepStrictEqual(ended, { followed: false, forced: false }, said)
      }),
    // One CLI server from source, up to 15 s of grace after its teardown.
    120_000,
  )

  it.live(
    'exits by itself while the mail it follows is still unread',
    () =>
      Effect.gen(function* () {
        const { said, ...ended } = yield* stoppedAfterMail({ wake: true })
        assert.deepStrictEqual(ended, { followed: true, forced: false }, said)
      }),
    // One CLI server from source, one scripted turn, up to 15 s of grace after its teardown.
    120_000,
  )
})
