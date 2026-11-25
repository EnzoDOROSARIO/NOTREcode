import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@maocode/kernel'
import { healthReport } from '@maocode/observability'
import { messagesSend, threadsCreate } from '@maocode/threads/contracts'
import { Effect, Layer, Schema } from 'effect'
import { DoctorReport, local, type ProfileOptions, Runtime } from '../src/index.ts'
import { environment, platform, scratch } from './harness.ts'

/** The nine built-in checks a plugin may only append to. */
const builtinChecks = ['home', 'database', 'config', 'plugins', 'trust', 'lkg', 'accounts', 'health', 'disk'] as const

/** One process lifetime on `home`, as an entry point runs it: `use` runs inside the runtime layer, closed when it ends. */
const session = <A, E>(options: { readonly home: string; readonly profile?: ProfileOptions; readonly use: Effect.Effect<A, E, Kernel | Runtime> }) =>
  options.use.pipe(Effect.provide(local(options.profile).pipe(Layer.provide(environment({ MAOCODE_HOME: options.home })))))

describe('installation.doctor', () => {
  it.live(
    'is an operation: the nine built-in checks, a check set a plugin only appends to, and a hint on every warn or fail',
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
