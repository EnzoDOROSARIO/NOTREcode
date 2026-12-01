import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@maocode/kernel'
import { local, type OnboardingStep } from '@maocode/runtime'
import { ConfigProvider, Effect, FileSystem, Layer, Path, Schema } from 'effect'
import { capabilityBuiltins } from '../src/builtins.ts'

/**
 * The `adopt-logins` step on a machine with no Claude Code, Codex, OpenCode, Copilot or Vibe login: it must not read ✓
 * (quality-k-setup #6: a ✓ that means "nothing to do" has to say so), and it ✓s once a login is adopted. The step is
 * evaluated the way onboarding does it (`packages/runtime/src/manifest.ts` `OnboardingCheck`), because the manager that
 * reports it is not this package's dependency: done when the value at `path` is present, or equals one of `anyOf`.
 */
const isRecord = Schema.is(Schema.Record(Schema.String, Schema.Json))

/** The value at a dotted path (`logins.0.account`); a missing segment is `null`. */
const valueAt = (value: Schema.Json, path: string | undefined): Schema.Json => {
  if (path === undefined || path === '') return value
  let current: Schema.Json = value
  for (const segment of path.split('.')) {
    if (Array.isArray(current)) current = current[Number(segment)] ?? null
    else if (isRecord(current)) current = current[segment] ?? null
    else return null
  }
  return current
}

/** Present: not null, false, 0, "", [] or {}. */
const isPresent = (value: Schema.Json) =>
  !(
    value === null ||
    value === false ||
    value === 0 ||
    value === '' ||
    (Array.isArray(value) && value.length === 0) ||
    (isRecord(value) && Object.keys(value).length === 0)
  )

const isDone = (step: OnboardingStep, output: Schema.Json) => {
  const value = valueAt(output, step.check.path)
  return step.check.anyOf === undefined ? isPresent(value) : step.check.anyOf.some(expected => JSON.stringify(expected) === JSON.stringify(value))
}

/** An operation's encoded output as JSON: what an onboarding check reads at its path. */
const invokeJson = (id: string, input: Schema.Json = {}) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    return Schema.decodeUnknownSync(Schema.Json)(yield* kernel.invokeEncoded(id, input))
  })

/** Every profile variable pinned under a scratch home: an inherited one would adopt the developer's logins. */
const scratchEnv = (path: Path.Path, root: string, home: string) => ({
  MAOCODE_HOME: path.join(root, 'maocode'),
  HOME: home,
  CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
  CODEX_HOME: path.join(home, '.codex'),
  COPILOT_HOME: path.join(home, '.copilot'),
  VIBE_HOME: path.join(home, '.vibe'),
  XDG_DATA_HOME: path.join(home, '.local', 'share'),
})

/** A runtime on `env`, keeping only the entry the step belongs to: the check runs on what this machine really has. */
const installation = (env: Readonly<Record<string, string>>) =>
  local({
    project: null,
    pluginLoad: 'off',
    onlyBuiltins: ['ai-accounts'],
    builtins: capabilityBuiltins({ project: null, platform: NodeServices.layer, enabled: new Set(['ai-accounts']), scriptedTurns: undefined }),
  }).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env })))))

/** The declared step, read off the entry a profile composes: what `onboarding.status` reports for `ai-accounts`. */
const adoptLoginsStep = (): OnboardingStep => {
  const entry = capabilityBuiltins({ project: null, platform: NodeServices.layer, enabled: new Set(['ai-accounts']), scriptedTurns: undefined }).find(
    builtin => builtin.id === 'ai-accounts',
  )
  assert.isDefined(entry, 'the ai-accounts entry is declared')
  const step = entry?.manifest?.onboarding?.find(each => each.id === 'adopt-logins')
  assert.isDefined(step, 'ai-accounts declares the adopt-logins step')
  if (step === undefined) throw new Error('ai-accounts declares no adopt-logins step')
  return step
}

describe('the adopt-logins onboarding step on a home with no CLI login', () => {
  it.live(
    'is not done, and says why; it is done once a login is adopted',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-adopt-logins-' })
          const home = path.join(root, 'home')
          yield* fs.makeDirectory(home, { recursive: true })
          const env = scratchEnv(path, root, home)
          const step = adoptLoginsStep()
          // The hint is shown in both states, so it may never claim a login exists before one is found, nor a state
          // nobody checked: it says what the step does and what to do when nothing is listed.
          assert.notInclude(step.hint, 'were found', 'the hint does not claim a profile was found before anything looked')
          assert.notInclude(step.hint, 'not needed', 'the hint never claims the step is not needed')
          assert.notInclude(step.hint, 'No CLI login found', 'the hint never claims nothing was found before anything looked')

          yield* Effect.gen(function* () {
            const empty = yield* invokeJson('accounts.detect')
            // Nothing detects a login, so `pending` is 0 and `settled` is true: "settled" means no login is *waiting*,
            // not that one was adopted, and reading it is what made the step ✓ on a machine with none.
            assert.deepInclude(empty, { logins: [], pending: 0, settled: true })
            assert.isFalse(isDone(step, empty), 'nothing to adopt is not ✓')

            // A CLI signs in: it creates its default profile, and the step has something to adopt.
            yield* fs.makeDirectory(path.join(home, '.claude'), { recursive: true })
            const waiting = yield* invokeJson('accounts.detect')
            assert.deepInclude(waiting, { pending: 1, settled: false })
            assert.isNull(valueAt(waiting, 'logins.0.account'), 'the login exists and no account uses it yet')
            assert.isFalse(isDone(step, waiting), 'a login nobody adopted is not ✓')

            yield* invokeJson('accounts.adopt')
            const adopted = yield* invokeJson('accounts.detect')
            assert.deepInclude(adopted, { pending: 0, settled: true })
            assert.strictEqual(valueAt(adopted, 'logins.0.account'), 'claude-default', 'the login has its account')
            assert.isTrue(isDone(step, adopted), 'an adopted login ✓s the step')
          }).pipe(Effect.provide(installation(env)))
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
    // A boot of the runtime (SQLite, the built-ins) on a scratch home: seconds, not milliseconds.
    30_000,
  )

  it.live(
    'two detected logins, the second adopted: the step is done',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-adopt-logins-second-' })
          const home = path.join(root, 'home')
          yield* fs.makeDirectory(home, { recursive: true })
          const env = scratchEnv(path, root, home)
          const step = adoptLoginsStep()

          yield* Effect.gen(function* () {
            // Two CLIs sign in; only the second login is adopted.
            yield* fs.makeDirectory(path.join(home, '.claude'), { recursive: true })
            yield* fs.makeDirectory(path.join(home, '.codex'), { recursive: true })
            yield* invokeJson('accounts.adopt', { kinds: ['codex'] })
            const detected = yield* invokeJson('accounts.detect')
            assert.isNull(valueAt(detected, 'logins.0.account'), 'the first detected login has no account')
            assert.isTrue(isDone(step, detected), 'any adopted login ticks the step')
          }).pipe(Effect.provide(installation(env)))
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
    // A boot of the runtime (SQLite, the built-ins) on a scratch home: seconds, not milliseconds.
    30_000,
  )
})
