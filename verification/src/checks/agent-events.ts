import { connect, connectLocal } from '@maocode/sdk'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { type Check, CheckFailure, Checks } from '../check.ts'
import { Commands } from '../command.ts'

/**
 * `plugins/agent-loop/README.md` Open 1: "`agent.events` is per process and per plugin generation: a hot reload of this
 * plugin starts a new feed, and turns resumed in another process publish there. Cross-process delivery needs the
 * transport." `plugins/agent-runtimes/README.md` Open 3 adds that external runs publish no live events at all. The
 * transport *does* carry the feed to a remote caller — this proves it end to end, which no test claimed.
 *
 * The first turn may race the subscription (the feed is live, not replayed), so the check reads the stream while
 * running two scripted turns: by the second one the server's subscriber exists, and an event from it cannot be missed.
 * The models are scripted, so this spends no tokens.
 */

const token = 'verify-remote-events-43c9'
const greeting = [{ text: ['Hello ', 'from the agent.'], usage: { inputTokens: 10, outputTokens: 4 } }]

const serverConfig = {
  server: {
    port: 0,
    tokens: [{ token: 'secret:VERIFY', participant: { id: 'verify', kind: 'human' } }],
    expose: ['@default', 'agent.run', 'agent.events', 'tools.list'],
  },
}

/** A rejected Promise as an Effect, keeping the value's tag and message in the failure. */
const attempt = <A>(call: () => Promise<A>) =>
  Effect.tryPromise({
    try: call,
    catch: error =>
      new CheckFailure({
        message: `${error instanceof Error ? error.message : String(error)}`,
        hint: 'the SDK names the fix: run `errorHint`, or check `server.expose` and the token.',
      }),
  })

export const remoteEvents: Check = {
  id: 'agents/remote-events',
  title: 'A remote client receives live `agent.events` over the WebSocket transport',
  cost: 'none',
  ledger: 'R1',
  requires: {},
  run: () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* Commands.asCheck(fs.makeTempDirectoryScoped({ prefix: 'maocode-verify-events-' }), 'could not create a temp home')
      const home = path.join(root, 'home')
      yield* Commands.asCheck(fs.makeDirectory(home, { recursive: true }), 'could not create the installation home')
      yield* Commands.asCheck(fs.writeFileString(path.join(home, 'config.json'), JSON.stringify(serverConfig, null, 2)), 'could not write the config')

      const host = yield* Effect.acquireRelease(
        Effect.sync(() =>
          connectLocal({
            home,
            project: null,
            profile: 'server',
            env: { MAOCODE_SECRET_VERIFY: token },
            capabilities: ['models', 'agent-loop'],
            scripted: greeting,
          }),
        ),
        client => Effect.promise(() => client.close()),
      )
      const info = yield* attempt(() => host.call('runtime.info', {}))
      const address = info.server
      if (address === null) return yield* Effect.fail(new CheckFailure({ message: 'the server profile bound no address: check `server.port`' }))

      const client = yield* Effect.acquireRelease(
        attempt(() => connect(address.url, { token })),
        opened => Effect.promise(() => opened.close()),
      )
      const thread = yield* attempt(() => client.threads.create({ title: 'Remote events' }))

      // The namespace call keeps the event a decoded `AgentEvent`: `stream('<id>')` would be plain JSON.
      const firstEvent = Stream.fromAsyncIterable(
        client.agent.events({ threadId: thread.id }),
        error => new CheckFailure({ message: `the agent.events stream failed: ${String(error)}`, hint: 'Is `agent.events` in `server.expose`?' }),
      ).pipe(Stream.take(1), Stream.runHead)

      const turns = Effect.gen(function* () {
        yield* attempt(() => client.chat(thread.id, 'Say hello'))
        yield* attempt(() => client.chat(thread.id, 'Say hello again'))
      })
      const [head] = yield* Effect.all(
        [
          firstEvent.pipe(
            Effect.timeout('60 seconds'),
            Effect.catchTag('TimeoutError', () => Effect.fail(new CheckFailure({ message: 'no agent event reached the remote client within 60 s' }))),
          ),
          turns.pipe(Effect.map(() => undefined)),
        ],
        { concurrency: 'unbounded' },
      )
      if (head === undefined || head._tag === 'None')
        return yield* Effect.fail(new CheckFailure({ message: 'no agent event reached the remote client within 60 s' }))

      const event = head.value
      yield* Checks.requireThat(
        event._tag !== 'Lagged' && event.step >= 0 && event.threadId === thread.id,
        `the event is not this thread's: ${JSON.stringify(event)}`,
      )
      return Checks.passed(`live ${event._tag} for thread ${thread.id} arrived over the socket`, JSON.stringify(event))
    }),
}
