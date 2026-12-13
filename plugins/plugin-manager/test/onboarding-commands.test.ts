import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, Tracer } from 'effect'
import { onboardingStatus, pluginsList } from '../src/contracts.ts'
import { scratch, session } from './harness.ts'

/**
 * Golden rule 11: a first-run step names the one next step, and that step is a command a person can type. A command
 * carrying a JSON payload (`notre plugins configure models '{"accounts":[…]'`) is not one: it is cut off in the card, it
 * needs quoting the shell eats, and nobody types it from memory. Every step that offers a command offers a runnable one:
 * flags or a shell word, never a JSON literal, and the API-key step names the account command whose flags the CLI
 * prints (`notre help accounts add`).
 */

/** The opening of a JSON payload in a command: `{"…` or `["…`. */
const jsonOpening = /[{[]"/u

// Each test boots a runtime (SQLite, built-ins, the plugin host): seconds, not milliseconds.
const boots = 30_000

describe('onboarding commands', () => {
  it.live(
    'every step that prints a command prints one a person can type, never a JSON payload',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const report = yield* kernel.invoke(onboardingStatus, {})
            const commands = report.steps.flatMap(step => (step.command === null ? [] : [{ key: `${step.plugin}/${step.id}`, command: step.command }]))
            // A loop over nothing passes whatever the steps say: name what it read.
            assert.includeMembers(
              commands.map(each => each.key),
              ['harness/trust', 'harness/first-thread'],
            )
            assert.deepStrictEqual(
              commands.filter(each => jsonOpening.test(each.command)),
              [],
              'a step prints a command a person can type, never a JSON payload',
            )
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'the API-key account step prints the accounts command with the flags `notre help accounts add` lists, its provider and secret from the prompts',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const report = yield* kernel.invoke(onboardingStatus, {})
            const account = report.steps.find(step => step.plugin === 'harness' && step.id === 'model-account')
            assert.isDefined(account, 'the API-key step is in the report')
            // The prompt defaults resolved: provider `anthropic`, the secret alias `ANTHROPIC_KEY`.
            assert.strictEqual(account?.command, 'notre accounts add --kind api --provider anthropic --secret secret:ANTHROPIC_KEY')
            // The action is unchanged: the step still configures the models plugin, and the command is its terminal twin.
            assert.strictEqual(account?.action?.operation, 'plugins.configure')
            assert.deepStrictEqual(account?.action?.input, {
              id: 'models',
              config: { accounts: [{ id: '{{provider}}', provider: '{{provider}}', apiKey: 'secret:{{secret}}' }] },
            })
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'one onboarding.status reads the skipped steps once and collects the installation once, and plugins.list keeps its order',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const spans: Array<Tracer.NativeSpan> = []
            const tracer = Tracer.make({
              span: options => {
                const span = new Tracer.NativeSpan(options)
                spans.push(span)
                return span
              },
            })
            const traced = <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.provideService(effect, Tracer.Tracer, tracer)
            yield* kernel.invoke(onboardingStatus, {})
            const before = spans.length
            yield* traced(kernel.invoke(onboardingStatus, {}))
            const seen = spans.slice(before)
            // The models step's `plugins.info` reads the installation's own settings once per call; the state file is the
            // read a plugin's steps could multiply.
            const reads = seen.filter(span => span.name === 'config file read' && String(span.attributes.get('file')).endsWith('onboarding.json')).length
            const lists = seen.filter(span => span.name === 'plugins collect').length
            assert.strictEqual(reads, 1, 'onboarding.json once for every plugin of the call')
            assert.strictEqual(lists, 1, "the recommended-plugins check reuses the call's collect")

            const first = yield* kernel.invoke(pluginsList, {})
            const again = yield* kernel.invoke(pluginsList, {})
            assert.deepStrictEqual(
              again.map(plugin => plugin.id),
              first.map(plugin => plugin.id),
            )
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    boots,
  )
})
