import * as NodeServices from '@effect/platform-node/NodeServices'
import { describe, expect, it } from '@effect/vitest'
import { Effect, Exit, FileSystem, Path, Runtime } from 'effect'
import { type Check, type Cost, Checks } from '../src/check.ts'
import { Periodic } from '../src/periodic.ts'

/** Checks that only count their runs: the guard is proved by what the runner invokes, not by what a real check spends. */
const counted = () => {
  const runs: Array<string> = []
  const make = (id: string, cost: Cost): Check => ({
    id,
    title: `${id} proves something`,
    cost,
    ledger: 'T1',
    requires: {},
    run: () => Effect.sync(() => (runs.push(id), Checks.passed('ran'))),
  })
  return { runs, checks: [make('models/spend-tokens', 'tokens'), make('compute/spend-money', 'money'), make('sdk/free', 'none')] }
}

const repoRoot = Effect.map(Path.Path, path => path.resolve(import.meta.dirname, '..', '..'))

describe('verify:periodic guard', () => {
  it.effect('a run without --only or --all lists every check with its spend class, runs none and exits 2', () =>
    Effect.gen(function* () {
      const { runs, checks } = counted()
      const exit = yield* Effect.exit(Periodic.run({ args: [], checks, repoRoot: yield* repoRoot }))
      expect(runs).toEqual([])
      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isSuccess(exit)) return
      const error = exit.cause.reasons.find(reason => reason._tag === 'Fail')?.error
      expect(error?._tag).toBe('UnfilteredRun')
      expect(Runtime.getErrorExitCode(error)).toBe(2)
      expect(error?.message).toContain('2 of 3 checks spend tokens or money')
      expect(error?.message).toMatch(/models\/spend-tokens\s+tokens\s+models\/spend-tokens proves something/u)
      expect(error?.message).toMatch(/compute\/spend-money\s+money/u)
      expect(error?.message).toMatch(/sdk\/free\s+none/u)
      expect(error !== undefined && 'hint' in error ? error.hint : '').toContain('--all')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('--all runs every check and writes the report', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const out = yield* fs.makeTempDirectoryScoped({ prefix: 'verify-periodic-' })
      const { runs, checks } = counted()
      yield* Periodic.run({ args: ['--all', '--out', out], checks, repoRoot: yield* repoRoot })
      expect(runs).toEqual(['models/spend-tokens', 'compute/spend-money', 'sdk/free'])
      expect((yield* fs.readDirectory(out)).some(file => file.endsWith('.json'))).toBe(true)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('--only runs the selection; --dry lists without running; --all with --only is a usage error', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const out = yield* fs.makeTempDirectoryScoped({ prefix: 'verify-periodic-' })
      const root = yield* repoRoot
      const { runs, checks } = counted()
      yield* Periodic.run({ args: ['--only', 'sdk/free', '--out', out], checks, repoRoot: root })
      yield* Periodic.run({ args: ['--dry'], checks, repoRoot: root })
      const both = yield* Effect.flip(Periodic.run({ args: ['--all', '--only', 'sdk/free'], checks, repoRoot: root }))
      expect(runs).toEqual(['sdk/free'])
      expect(both._tag).toBe('UsageError')
      expect(Runtime.getErrorExitCode(both)).toBe(2)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('--skip-slow leaves a slow check out of --all', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const out = yield* fs.makeTempDirectoryScoped({ prefix: 'verify-periodic-' })
      const { runs, checks } = counted()
      const slow: Check = { ...checks[2]!, id: 'scratch/smoke', slow: true, run: () => Effect.sync(() => (runs.push('scratch/smoke'), Checks.passed('ran'))) }
      yield* Periodic.run({ args: ['--all', '--skip-slow', '--out', out], checks: [...checks, slow], repoRoot: yield* repoRoot })
      expect(runs).toEqual(['models/spend-tokens', 'compute/spend-money', 'sdk/free'])
      expect(Periodic.listing([slow])).toMatch(/scratch\/smoke\s+none\s+slow/u)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it('a topic filter matches `topic.*` and `topic/*`, never a longer topic', () => {
    expect(Periodic.matches(['sdk.*'], 'sdk/browser-bundle')).toBe(true)
    expect(Periodic.matches(['sdk/*'], 'sdk/browser-bundle')).toBe(true)
    expect(Periodic.matches(['sdk.*'], 'sdkx/other')).toBe(false)
    expect(Periodic.matches(['sdk/browser-bundle'], 'sdk/browser-bundle')).toBe(true)
  })
})
