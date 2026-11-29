import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema, type Scope } from 'effect'
import { recordOutput, runCliIn, scratch, withScript } from './harness.ts'

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

/** Read, then edit: an edit parks the turn on an approval in the default `ask` mode, so one run is left `waitingApproval`. */
const editScript = [
  { text: ['Reading.'], toolCalls: [{ name: 'fs_read', params: { path: 'notes.txt' } }] },
  { toolCalls: [{ name: 'fs_edit', params: { path: 'notes.txt', edits: [{ old: 'hello', new: 'goodbye' }] } }] },
  { text: ['Edited.'] },
]

/** The `Running here` fields the section reads, as `--json` prints them beside the runtime info. */
const RunningHere = Schema.Struct({
  runs: Schema.NullOr(
    Schema.Array(
      Schema.Struct({
        runId: Schema.String,
        threadId: Schema.NullOr(Schema.String),
        kind: Schema.String,
        state: Schema.String,
        updatedAt: Schema.Number,
      }),
    ),
  ),
  processes: Schema.NullOr(Schema.Array(Schema.Struct({ name: Schema.String, status: Schema.String, startedAt: Schema.Number }))),
  keepAwake: Schema.NullOr(
    Schema.Struct({ inhibited: Schema.Boolean, inhibitor: Schema.String, holders: Schema.Array(Schema.Struct({ label: Schema.String })) }),
  ),
  leftovers: Schema.NullOr(Schema.Struct({ items: Schema.Array(Schema.Struct({ id: Schema.String, kind: Schema.String })) })),
})

const Running = Schema.Struct({ running: RunningHere })
const decodeRunning = Schema.decodeUnknownSync(Schema.fromJsonString(Running))

describe('mao status', () => {
  live(
    'names what plugins.load switches off and which model answers a turn, so neither line reads as "plugins are off"',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const status = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['status'] })
        assert.isTrue(status.success, status.output)
        // The setting names the plugin files; the builtins load whatever it says, so the line says which is which.
        assert.include(status.stdout, 'plugins off: no plugin file loads, the builtins below do')
        assert.match(status.stdout, /^builtins threads, runs, inbox/mu)
        // A fresh installation has no account: the one line a new user needs names the model and the next step.
        assert.match(status.stdout, /^model   offline\/default \(nothing answers yet: mao setup\)$/mu)
      }),
    20_000,
  )

  live(
    'Running here says nothing runs on an installation that runs nothing, and lists a parked run with its state, its age and the follow hint',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const status = (args: ReadonlyArray<string>, env?: Readonly<Record<string, string>>) => {
          const run = { home: dirs.home, project: dirs.project, args }
          return env === undefined ? runCliIn(run) : runCliIn({ ...run, env })
        }
        // Nothing ran on this home: the section exists and says so, in one line, instead of an empty heading.
        const idle = yield* status(['status'])
        assert.isTrue(idle.success, idle.output)
        assert.match(idle.stdout, /^Running here\n {2}nothing runs here$/mu)

        yield* dirs.write('notes.txt', 'hello world\n')
        const turn = yield* status(['-p', 'change hello', '--output-format', 'json'], yield* withScript(dirs, editScript, 'edit.json'))
        // The turn parks on the edit's approval: the run is what stayed behind, and what the section has to name.
        const run = yield* status(['runs', 'list', '--json'])
        const runs = Schema.decodeUnknownSync(
          Schema.fromJsonString(Schema.Array(Schema.Struct({ threadId: Schema.NullOr(Schema.String), state: Schema.String }))),
        )(run.stdout)
        const threadId = runs[0]?.threadId ?? ''
        assert.strictEqual(runs[0]?.state, 'waitingApproval', turn.output)
        const short = threadId.slice(0, 8)

        const busy = yield* status(['status'])
        assert.isTrue(busy.success, busy.output)
        assert.match(busy.stdout, new RegExp(`^ {2}thread ${short} waiting for you · \\d+ [a-z]+ · mao chat ${short} --follow$`, 'mu'))
        assert.notInclude(busy.stdout, 'nothing runs here')
        yield* recordOutput({
          name: 'status-running',
          command: 'mao status',
          text: busy.stdout,
          replace: [
            [dirs.home, '<home>'],
            [dirs.project, '<project>'],
            [threadId, '<thread>'],
            // The block prints the 8-character prefix `mao chat` takes, so the recording replaces it beside the full id.
            [short, '<thread>'],
          ],
        })

        // `--json` carries the same reading as data, so a script never parses the block.
        const json = decodeRunning((yield* status(['status', '--json'])).stdout)
        assert.strictEqual(json.running.runs?.[0]?.threadId, threadId)
        assert.strictEqual(json.running.runs?.[0]?.state, 'waitingApproval')
        // A one-shot `mao status` boots no capability, so the supervisor's table is not served here: the field is
        // `null`, not `[]`, and the section leaves the line out rather than claiming no process runs.
        assert.isNull(json.running.processes)
        // The parked turn left an artifact nobody will read back: whatever the ledger counts, the line counts the same.
        if (json.running.leftovers !== null)
          assert.match(busy.stdout, new RegExp(`^ {2}leftovers ${json.running.leftovers.items.length} · mao leftovers$`, 'mu'))
      }),
    40_000,
  )

  live(
    'Running here lists a managed process an installation enables, with its age and the command that shows more',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        // The supervisor is a capability a plain command does not boot: an installation opts in, and status reads it.
        yield* fs.writeFileString(path.join(dirs.home, 'config.json'), JSON.stringify({ plugins: { builtin: { processes: { enabled: true } } } }))
        const mao = (args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })
        const started = yield* mao(['processes', 'start', 'ticker', '--command', 'sleep 30'])
        assert.isTrue(started.success, started.output)
        yield* Effect.addFinalizer(() => mao(['processes', 'stop', 'ticker']).pipe(Effect.ignore))
        yield* Effect.addFinalizer(() => mao(['processes', 'shutdown']).pipe(Effect.ignore))

        const status = yield* mao(['status'])
        assert.isTrue(status.success, status.output)
        assert.match(status.stdout, /^Running here\n {2}process ticker running · \d+ [a-z]+ · mao ps$/mu)
        assert.notInclude(status.stdout, 'nothing runs here')
        const json = decodeRunning((yield* mao(['status', '--json'])).stdout)
        assert.deepStrictEqual(
          json.running.processes?.map(process => process.name),
          ['ticker'],
        )
      }),
    40_000,
  )
})
