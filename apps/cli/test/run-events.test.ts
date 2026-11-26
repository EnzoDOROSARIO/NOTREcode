import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type RunEvent, runsWatch, type RunState } from '@maocode/runs/contracts'
import { threadsCreate } from '@maocode/threads/contracts'
import { ConfigProvider, Effect, FileSystem, Layer, Path, Stdio, Stream, Terminal, type Scope } from 'effect'
import { bufferedOutput } from '../src/output.ts'
import { withCliRuntime } from '../src/runtime.ts'
import { turns, type TurnEvent } from '../src/turn.ts'

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer)), timeout)

const script = JSON.stringify([{ text: ['Counted.'], usage: { inputTokens: 40, outputTokens: 10 } }])

const terminalRunStates: ReadonlyArray<RunState> = ['completed', 'failed', 'cancelled']

/** A terminal nothing reads: the turn does not prompt (the approval policy approves). */
const quietTerminal = Layer.effect(
  Terminal.Terminal,
  Effect.succeed(
    Terminal.make({
      columns: Effect.succeed(80),
      rows: Effect.succeed(24),
      size: Effect.die('not a terminal'),
      readInput: Effect.die('not a terminal'),
      readLine: Effect.die('not a terminal'),
      display: () => Effect.void,
    }),
  ),
)

/** What the CLI's own harness provides for one command, minus the command: the test drives the turn itself. */
const environment = (dirs: { readonly home: string; readonly project: string; readonly script: string }) =>
  Layer.mergeAll(
    ConfigProvider.layer(
      ConfigProvider.fromEnv({
        env: { HOME: dirs.home, MAOCODE_HOME: dirs.home, MAOCODE_PROJECT: dirs.project, MAOCODE_SHARED_SERVER: 'off', MAOCODE_SCRIPTED_MODEL: dirs.script },
      }),
    ),
    Stdio.layerTest({ stdin: Stream.make(new Uint8Array()), stdinIsTerminal: Effect.succeed(false), stdoutIsTerminal: Effect.succeed(false) }),
    quietTerminal,
  )

/**
 * A journal follower must not lose lines. `mao chat new` forks a follower over `runs.watch` and interrupts it the moment
 * the run settles, so events it had read but not yet rendered were dropped: on a loaded machine the activity lines of an
 * otherwise identical recording came and went.
 */
describe('a turn prints every run event the journal holds', () => {
  live(
    'a run that settles before the renderer caught up still prints every activity line',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-run-events-' })
        const home = path.join(root, 'home')
        const project = path.join(root, 'project')
        const scriptFile = path.join(root, 'turns.json')
        for (const directory of [home, project]) yield* fs.makeDirectory(directory, { recursive: true })
        yield* fs.writeFileString(scriptFile, script)
        const buffered = yield* bufferedOutput
        const events: Array<TurnEvent> = []
        const outcome = yield* withCliRuntime(({ kernel }) =>
          Effect.gen(function* () {
            const thread = yield* kernel.invoke(threadsCreate, { title: 'run events' })
            // The renderer is slower than the run: 60 ms per event leaves the follower behind when the run settles.
            const run = yield* turns.run({
              kernel,
              threadId: thread.id,
              start: { _tag: 'message', parts: [{ _tag: 'Text', text: 'count the files' }] },
              agent: undefined,
              model: undefined,
              decide: () => Effect.succeed('approve'),
              emit: ({ event }) => Effect.sleep('60 millis').pipe(Effect.andThen(Effect.sync(() => events.push(event)))),
            })
            const journal = yield* kernel.stream(runsWatch, { runId: run.run.runId }).pipe(
              Stream.takeUntil(entry => entry.event._tag === 'Lifecycle' && terminalRunStates.includes(entry.event.state)),
              Stream.runCollect,
            )
            return { run, journal: Array.from(journal) }
          }),
        ).pipe(Effect.provide(Layer.mergeAll(buffered.layer, environment({ home, project, script: scriptFile }))))
        assert.strictEqual(outcome.run.run.state, 'completed')
        const described = (event: RunEvent) =>
          event.event._tag === 'Activity'
            ? [`${event.event.name}:${event.event.status}`]
            : event.event._tag === 'Lifecycle'
              ? [`state:${event.event.state}`]
              : []
        const printed = events.flatMap(event =>
          event.type === 'run_activity' ? [`${event.name}:${event.status}`] : event.type === 'run' ? [`state:${event.state}`] : [],
        )
        const journaled = outcome.journal.flatMap(described)
        // In order, none dropped: the interrupted follower used to lose its tail.
        assert.deepStrictEqual(printed, journaled)
      }),
    // One boot of the full CLI profile plus a scripted turn whose renderer is deliberately slow.
    30_000,
  )
})
