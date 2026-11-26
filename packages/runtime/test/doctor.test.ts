import { assert, describe, it } from '@effect/vitest'
import { Kernel, contribute, defineOperation, definePlugin } from '@maocode/kernel'
import { healthReport } from '@maocode/observability'
import { messagesSend, threadsCreate } from '@maocode/threads/contracts'
import { Effect, FileSystem, Layer, Path, Schema } from 'effect'
import { DoctorReport, local, type ProfileOptions, Runtime } from '../src/index.ts'
import { environment, platform, scratch } from './harness.ts'

/** A broken accounts store: `accounts.list` fails with a real error, which the doctor check must report. */
class FixtureAccountsFailure extends Schema.TaggedError<FixtureAccountsFailure>()('FixtureAccountsFailure', {
  message: Schema.String,
  hint: Schema.String,
}) {}

const accountsListFixture = defineOperation({
  id: 'accounts.list',
  kind: 'query',
  description: 'A fixture accounts store that cannot be read. Read-only.',
  input: Schema.Struct({}),
  output: Schema.Array(Schema.Unknown),
  error: FixtureAccountsFailure,
})

const brokenAccountsPlugin = definePlugin({
  id: 'fixture-broken-accounts',
  version: '1.0.0',
  operations: [accountsListFixture],
  setup: Effect.succeed([
    contribute(accountsListFixture).impl({
      name: 'broken',
      run: () => Effect.fail(new FixtureAccountsFailure({ message: 'the account store is unreadable', hint: 'Repair or replace the store.' })),
    }),
  ]),
})

/** An accounts store holding the one account the test profile declares and someone created: `claude-work`. */
const oneAccountPlugin = definePlugin({
  id: 'fixture-one-account',
  version: '1.0.0',
  operations: [accountsListFixture],
  setup: Effect.succeed([
    contribute(accountsListFixture).impl({
      name: 'one',
      run: () => Effect.succeed([{ account: { id: 'claude-work', enabled: true }, auth: { state: 'authenticated', detail: 'signed in' } }]),
    }),
  ]),
})

const pluginsListFixture = defineOperation({
  id: 'plugins.list',
  kind: 'query',
  description: 'A fixture plugin manager whose list cannot be read. Read-only.',
  input: Schema.Struct({}),
  output: Schema.Array(Schema.Unknown),
  error: FixtureAccountsFailure,
})

const brokenPluginListPlugin = definePlugin({
  id: 'fixture-broken-plugin-list',
  version: '1.0.0',
  operations: [pluginsListFixture],
  setup: Effect.succeed([
    contribute(pluginsListFixture).impl({
      name: 'broken',
      run: () => Effect.fail(new FixtureAccountsFailure({ message: 'the plugin index is unreadable', hint: 'Repair the plugin index.' })),
    }),
  ]),
})

/** The built-in checks a plugin may only append to; `secrets` is what the secret-stores plugin appends. */
const builtinChecks = ['home', 'database', 'config', 'plugins', 'trust', 'lkg', 'accounts', 'model', 'health', 'disk', 'secrets'] as const

/** One process lifetime on `home`, as an entry point runs it: `use` runs inside the runtime layer, closed when it ends. */
const session = <A, E>(options: {
  readonly home: string
  readonly profile?: ProfileOptions
  readonly env?: Readonly<Record<string, string>>
  readonly use: Effect.Effect<A, E, Kernel | Runtime>
}) => options.use.pipe(Effect.provide(local(options.profile).pipe(Layer.provide(environment({ MAOCODE_HOME: options.home, ...options.env })))))

describe('installation.doctor', () => {
  it.live(
    'is an operation: the ten built-in checks, a check set a plugin only appends to, and a hint on every warn or fail',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project, pluginLoad: 'off' },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            // The encoded boundary answers JSON: decode it into the report a client reads.
            const report = Schema.decodeUnknownSync(DoctorReport)(yield* kernel.invokeEncoded('installation.doctor', {}))
            assert.deepStrictEqual(
              report.findings.map(finding => finding.check),
              [...builtinChecks],
            )
            const problems = report.findings.filter(finding => finding.status === 'warn' || finding.status === 'fail')
            for (const finding of problems) {
              assert.isString(finding.hint, `${finding.check} carries a recovery hint`)
              assert.isAbove(finding.hint?.length ?? 0, 0, `${finding.check} hint is non-empty`)
            }
            const statuses = report.findings.map(finding => finding.status)
            const expectedWorst = statuses.includes('fail') ? 'fail' : statuses.includes('warn') ? 'warn' : 'ok'
            assert.strictEqual(report.worst, expectedWorst, 'worst is the worst finding, with skipped counting as ok')
            // A fresh home has no last known good build: a warning, and ai-accounts is opt-in in this profile.
            assert.strictEqual(report.findings.find(finding => finding.check === 'lkg')?.status, 'warn')
            assert.strictEqual(report.findings.find(finding => finding.check === 'accounts')?.status, 'skipped')
          }),
        })
      }).pipe(Effect.provide(platform)),
    // Boots the local runtime (SQLite, every built-in): ~0.4 s idle, over 2 s at load 30.
    15_000,
  )

  it.live(
    'a broken accounts store is a fail finding with its cause and a hint, not "ai-accounts is off"',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project, pluginLoad: 'off', plugins: [brokenAccountsPlugin] },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            // The encoded boundary answers JSON: decode it into the report a client reads.
            const report = Schema.decodeUnknownSync(DoctorReport)(yield* kernel.invokeEncoded('installation.doctor', {}))
            const accounts = report.findings.find(finding => finding.check === 'accounts')
            assert.strictEqual(accounts?.status, 'fail', 'a failed accounts.list is not skipped')
            assert.include(accounts?.summary ?? '', 'the account store is unreadable')
            assert.include(accounts?.hint ?? '', 'mao accounts list')
            assert.strictEqual(report.worst, 'fail')
          }),
        })
      }).pipe(Effect.provide(platform)),
    // Boots the local runtime (SQLite, every built-in): ~0.4 s idle, over 2 s at load 30.
    15_000,
  )

  it.live(
    'an account the active profile declares but the store does not have is a warn with the command that creates it',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* fs.makeDirectory(path.join(dirs.home, 'profiles'), { recursive: true })
        yield* fs.writeFileString(
          path.join(dirs.home, 'profiles', 'alex.json'),
          JSON.stringify({
            format: 'maocode.profile',
            version: 1,
            name: 'alex',
            accounts: [
              { provider: 'claude', name: 'claude-work' },
              { provider: 'codex', name: 'codex-alex2' },
            ],
          }),
        )
        yield* session({
          home: dirs.home,
          env: { MAOCODE_PROFILE: 'alex' },
          profile: { project: dirs.project, pluginLoad: 'off', plugins: [oneAccountPlugin] },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const report = Schema.decodeUnknownSync(DoctorReport)(yield* kernel.invokeEncoded('installation.doctor', {}))
            const accounts = report.findings.find(finding => finding.check === 'accounts')
            assert.strictEqual(accounts?.status, 'warn')
            // The store already holds claude-work: only the declared account nobody created is named.
            assert.include(accounts?.summary ?? '', 'codex-alex2')
            assert.notInclude(accounts?.summary ?? '', 'claude-work are not')
            assert.include(accounts?.hint ?? '', 'mao accounts declare')
          }),
        })
      }).pipe(Effect.provide(platform)),
    // Boots the local runtime (SQLite, every built-in): ~0.4 s idle, over 2 s at load 30.
    15_000,
  )

  it.live(
    'a plugin list that cannot be read is a fail finding with its cause, not "no unmet requirements"',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project, pluginLoad: 'off', plugins: [brokenPluginListPlugin] },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const report = Schema.decodeUnknownSync(DoctorReport)(yield* kernel.invokeEncoded('installation.doctor', {}))
            const plugins = report.findings.find(finding => finding.check === 'plugins')
            assert.strictEqual(plugins?.status, 'fail', 'a failed plugins.list is not read as nothing unmet')
            assert.include(plugins?.summary ?? '', 'the plugin index is unreadable')
            assert.include(plugins?.hint ?? '', 'mao plugins list')
          }),
        })
      }).pipe(Effect.provide(platform)),
    // Boots the local runtime (SQLite, every built-in): ~0.4 s idle, over 2 s at load 30.
    15_000,
  )

  it.live(
    'the health check reports a recorded background failure and carries its own recovery hint',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project, pluginLoad: 'off' },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* kernel.invoke(healthReport, {
              source: 'fixture.doctor',
              problem: 'the fixture could not write',
              hint: 'Run `mao health` and fix the fixture.',
            })
            // The encoded boundary answers JSON: decode it into the report a client reads.
            const report = Schema.decodeUnknownSync(DoctorReport)(yield* kernel.invokeEncoded('installation.doctor', {}))
            const health = report.findings.find(finding => finding.check === 'health')
            assert.strictEqual(health?.status, 'warn')
            assert.strictEqual(health?.hint, 'Run `mao health` and fix the fixture.')
            assert.strictEqual(report.worst, 'warn')
          }),
        })
      }).pipe(Effect.provide(platform)),
    // Boots the local runtime twice (the health store and the doctor call): ~0.4 s idle, over 2 s at load 30.
    15_000,
  )

  it.live(
    'the disk check warns on a database over the size it is given, never by running `df`',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project, pluginLoad: 'off' },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            // Grow the database past 1 MB with one large message: the check measures the file, not a disk-wide `df`.
            const thread = yield* kernel.invoke(threadsCreate, { title: 'disk' })
            yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'x'.repeat(2 * 1024 * 1024) }] })
            const report = Schema.decodeUnknownSync(DoctorReport)(yield* kernel.invokeEncoded('installation.doctor', { diskWarnMegabytes: 1 }))
            const disk = report.findings.find(finding => finding.check === 'disk')
            assert.strictEqual(disk?.status, 'warn')
            assert.include(disk?.summary ?? '', 'MB')
            assert.include(disk?.hint ?? '', 'mao runs prune')
            assert.strictEqual(report.worst, 'warn')
          }),
        })
      }).pipe(Effect.provide(platform)),
    // Boots the local runtime (SQLite, every built-in): ~0.4 s idle, over 2 s at load 30.
    15_000,
  )
})
