import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Path, Schema, type Scope } from 'effect'
import { fixtureClis, onlyOnPath, runCliIn, scratch } from './harness.ts'

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

const StepRow = Schema.Struct({
  plugin: Schema.String,
  id: Schema.String,
  status: Schema.String,
  hint: Schema.String,
  action: Schema.NullOr(Schema.Struct({ operation: Schema.String })),
})

const SetupReport = Schema.Struct({ steps: Schema.Array(StepRow) })

const stepOf = (steps: ReadonlyArray<typeof StepRow.Type>, key: string) => steps.find(step => `${step.plugin}/${step.id}` === key)

/**
 * Quality session (setup, Linux, vibe-linux): `mao setup` reported `ai-accounts/agent-runtimes` and
 * `harness/subscription-agent` ✓ while printing the prose that asks the user to turn runtimes on and to make the agent
 * the default, as if they had just done it. On a machine with nothing signed in the checks answer an empty list, so the
 * two rows must say that no subscription work is owed, and a first thread says what to create. Both boots on the same
 * pinned environment: the report may not flip between two runs that read the same logins.
 */
describe('mao setup: a subscription check that found nothing reports no action', () => {
  live(
    'the two done subscription rows say no action is needed, and the first thread says to start empty',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        // Nothing is signed in: the fixture CLIs answer `logged out`, so both checks resolve to an empty list and both
        // rows are done for having nothing to offer.
        const bin = yield* fixtureClis({
          root: dirs.root,
          home: dirs.home,
          profiles: { claude: { loggedIn: false }, codex: { loggedIn: false }, opencode: { loggedIn: false } },
        })
        yield* onlyOnPath(bin)
        // Every variable a driver reads to find a login, pinned under the one scratch root: neither boot may answer from
        // the logins this machine's owner has.
        const env = {
          HOME: dirs.home,
          CODEX_HOME: path.join(dirs.home, '.codex'),
          CLAUDE_CONFIG_DIR: path.join(dirs.home, '.claude'),
          COPILOT_HOME: path.join(dirs.home, '.copilot'),
          VIBE_HOME: path.join(dirs.home, '.vibe'),
          XDG_DATA_HOME: path.join(dirs.home, '.local', 'share'),
        }
        const boot = () =>
          runCliIn({ home: dirs.home, project: dirs.project, args: ['--json', 'setup'], env }).pipe(
            Effect.map(result => Schema.decodeUnknownSync(SetupReport)(JSON.parse(result.stdout)).steps),
          )

        const first = yield* boot()
        const second = yield* boot()

        const runtimes = { first: stepOf(first, 'ai-accounts/agent-runtimes'), second: stepOf(second, 'ai-accounts/agent-runtimes') }
        const subscription = { first: stepOf(first, 'harness/subscription-agent'), second: stepOf(second, 'harness/subscription-agent') }
        // Both checks found nothing waiting, so both rows are done: the report keeps saying what the check read.
        assert.strictEqual(runtimes.first?.status, 'done', 'no signed-in subscription waits for a runtime')
        assert.strictEqual(subscription.first?.status, 'done', 'no subscription agent waits to be the default')
        // ... and a done row may not ask for the work it just reported as unnecessary.
        assert.deepStrictEqual(
          { runtimes: runtimes.first?.hint, subscription: subscription.first?.hint },
          {
            runtimes: 'No subscription needs its runtime enabled.',
            subscription: 'No subscription agent needs to be selected.',
          },
        )
        // The same environment twice, the same answer: nothing about the report depends on which boot read it.
        assert.deepStrictEqual(
          { runtimes: runtimes.second?.hint, subscription: subscription.second?.hint },
          { runtimes: runtimes.first?.hint, subscription: subscription.first?.hint },
          'two boots on the same pinned logins report the same no-action rows',
        )

        // The first thread starts empty: the step's action is still `threads.create`, and its hint says how the agent
        // gets asked about the project — one message after the thread exists, not a prompt baked into the step. The hint
        // also names how to find the thread setup made (b30bb716a: its command is `mao threads list`, not a chat turn).
        const firstThread = stepOf(first, 'harness/first-thread')
        assert.strictEqual(
          firstThread?.hint,
          'Create an empty thread. Find it with mao threads list, then open it and send the first message.',
          'the first thread starts empty and is asked in a message',
        )
        assert.strictEqual(firstThread?.action?.operation, 'threads.create', 'the step still creates the thread')
      }),
    // Two full CLI boots (SQLite, every built-in) on a scratch home: seconds, not milliseconds.
    60_000,
  )
})
