import { assert, describe, it } from '@effect/vitest'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { contribute } from '@notrecode/kernel/contribution'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Context, Effect, Layer, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { accountsAdd, accountsEnable, accountsList, accountsMergeHomes } from '../src/contracts.ts'
import { accountsKernel } from './harness.ts'

/**
 * One CLI home is one account (owner, Fix-B). An installation that already holds two ids on one home, from before
 * `accounts.add` refused it (a detected login and a DSH import of the same home), keeps both until the person folds
 * them: `accounts.mergeHomes` previews which ids share a home, and with `apply: true` keeps the oldest, moves the
 * other's thread pins and every stored reference (runs, threads) to it, and keeps the folded id as an alias.
 */

/** A stand-in for the runtime's doctor, so the accounts plugin's finding is read the way `notre doctor` reads it. */
const doctor = defineOperation({
  id: 'installation.doctor',
  kind: 'query',
  description: 'Test doctor.',
  input: Schema.Struct({}),
  output: Schema.Struct({
    worst: Schema.Literals(['ok', 'warn', 'fail']),
    findings: Schema.Array(Schema.Struct({ check: Schema.String, status: Schema.String, summary: Schema.String, hint: Schema.NullOr(Schema.String) })),
  }),
})
const doctorPlugin = definePlugin({
  id: 'test-doctor',
  version: '0.0.0',
  operations: [doctor],
  setup: Effect.succeed([contribute(doctor).impl({ name: 'test', run: () => Effect.succeed({ worst: 'ok' as const, findings: [] }) })]),
})

/** Two accounts the old `accounts.add` let share one home: the oldest first, then the copy a later import minted. */
const sharedHome = Effect.gen(function* () {
  const { kernel, database } = yield* accountsKernel({ plugins: [doctorPlugin] })
  const services = yield* Layer.build(Layer.mergeAll(NodeServices.layer, SqlitePlatform.node({ filename: database })))
  const sql = Context.get(services, SqlClient.SqlClient)
  const kept = yield* kernel.invoke(accountsAdd, { id: 'claude-work', kind: 'claude' })
  yield* kernel.invoke(accountsAdd, { id: 'claude-dsh', kind: 'claude' })
  yield* kernel.invoke(accountsAdd, { id: 'codex-alone', kind: 'codex' })
  yield* sql`UPDATE ai_accounts SET profile_dir = ${kept.profileDir}, profile_owned = 0, created_at = created_at + 1 WHERE id = 'claude-dsh'`
  yield* sql`INSERT INTO ai_accounts_sticky (thread_id, kind, account_id, pinned) VALUES ('t1', 'claude', 'claude-dsh', 1)`
  yield* sql`CREATE TABLE runs (run_id TEXT PRIMARY KEY, input TEXT)`
  yield* sql`INSERT INTO runs (run_id, input) VALUES ('r1', '{"account":"claude-dsh"}'), ('r2', '{"account":"codex-alone"}')`

  return { kernel, sql, home: kept.profileDir ?? '' }
})

describe('accounts.mergeHomes', () => {
  it.effect('without apply it lists the ids sharing a home and changes nothing; doctor names the command', () =>
    Effect.gen(function* () {
      const { kernel, sql, home } = yield* sharedHome
      const preview = yield* kernel.invoke(accountsMergeHomes, {})
      assert.deepStrictEqual(preview, { applied: false, groups: [{ host: 'local', profileDir: home, kept: 'claude-work', folded: ['claude-dsh'] }], files: 0 })
      assert.deepStrictEqual((yield* kernel.invoke(accountsList, {})).map(each => each.account.id).sort(), ['claude-dsh', 'claude-work', 'codex-alone'])
      assert.deepStrictEqual(yield* sql`SELECT input FROM runs WHERE run_id = 'r1'`, [{ input: '{"account":"claude-dsh"}' }])
      const report = yield* kernel.invoke(doctor, {})
      const finding = report.findings.find(each => each.check === 'cli-homes')
      assert.strictEqual(report.worst, 'warn')
      assert.include(finding?.summary ?? '', 'claude-dsh')
      assert.include(finding?.hint ?? '', 'notre accounts merge-homes --yes')
    }),
  )

  it.effect('apply keeps the oldest id, moves pins and stored references to it, and the folded id still resolves', () =>
    Effect.gen(function* () {
      const { kernel, sql } = yield* sharedHome
      const applied = yield* kernel.invoke(accountsMergeHomes, { apply: true })
      assert.isTrue(applied.applied)
      assert.deepStrictEqual(
        applied.groups.map(group => [group.kept, group.folded]),
        [['claude-work', ['claude-dsh']]],
      )
      assert.deepStrictEqual((yield* kernel.invoke(accountsList, {})).map(each => each.account.id).sort(), ['claude-work', 'codex-alone'])
      assert.deepStrictEqual(yield* sql`SELECT account_id, pinned FROM ai_accounts_sticky WHERE thread_id = 't1'`, [{ account_id: 'claude-work', pinned: 1 }])
      assert.deepStrictEqual(yield* sql`SELECT run_id, input FROM runs ORDER BY run_id`, [
        { run_id: 'r1', input: '{"account":"claude-work"}' },
        { run_id: 'r2', input: '{"account":"codex-alone"}' },
      ])
      // A reference the sweep cannot reach (another project's config, a script) still names an account.
      assert.strictEqual((yield* kernel.invoke(accountsEnable, { account: 'claude-dsh' })).id, 'claude-work')
      // The alias stays reserved: no new account takes the folded id.
      assert.strictEqual((yield* Effect.flip(kernel.invoke(accountsAdd, { id: 'claude-dsh', kind: 'claude' })))._tag, 'AccountExists')
      assert.deepStrictEqual(yield* kernel.invoke(accountsMergeHomes, { apply: true }), { applied: true, groups: [], files: 0 })
      const report = yield* kernel.invoke(doctor, {})
      assert.strictEqual(report.findings.find(each => each.check === 'cli-homes')?.status, 'ok')
    }),
  )
})
