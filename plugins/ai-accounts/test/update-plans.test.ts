import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { migrate } from '@notrecode/storage'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Clock, Effect, FileSystem, Layer, Option, Path } from 'effect'
import { SqlClient } from 'effect/sql'
import { makeUpdatePlans, updatePlanMigrations } from '../src/update-plans.ts'
import type { HarnessUpdatePlan, HarnessUpdateTarget } from '../src/version-update-contract.ts'

const target = (provider: 'claude' | 'codex', from: string, to: string, fingerprint: string): HarnessUpdateTarget => ({
  provider,
  executable: provider,
  installOwner: 'npm',
  resolvedPath: `/tmp/npm-prefix/lib/node_modules/@scope/${provider}/bin/${provider}`,
  realPath: `/tmp/npm-prefix/lib/node_modules/@scope/${provider}/bin/${provider}`,
  state: 'ready',
  fromVersion: from,
  targetVersion: to,
  channel: 'registry latest',
  manager: 'npm',
  argv: ['/tmp/npm-prefix/bin/npm', 'install', '--global', '--ignore-scripts', `@scope/${provider}@${to}`],
  effects: 'replaces the package',
  rollback: 'npm install --global --ignore-scripts @scope/pkg@old',
  lockKey: '/tmp/npm-prefix',
  fingerprint,
  hint: 'runs npm',
})

const plan = (planId: string, createdAt: number, expiresAt: number, targets: ReadonlyArray<HarnessUpdateTarget>): HarnessUpdatePlan => ({
  planId,
  createdAt,
  expiresAt,
  targets,
  summary: { ready: targets.length, current: 0, manual: 0, missing: 0 },
})

/** One connection to the installation database, migrated: a second one proves a plan survives the process that made it. */
const connection = (file: string) =>
  Effect.gen(function* () {
    const services = yield* Layer.build(Layer.mergeAll(NodeServices.layer, SqlitePlatform.node({ filename: file })))
    const sql = yield* SqlClient.SqlClient.pipe(Effect.provideContext(services))
    yield* migrate({ plugin: 'ai-accounts', migrations: updatePlanMigrations }).pipe(Effect.provideContext(services))

    return makeUpdatePlans(sql)
  })

describe('harness update plans', () => {
  it.live(
    'keeps an approved plan where the next process finds it, and prunes the stale ones',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-update-plans-' })
          const file = path.join(root, 'database.sqlite')
          // Real milliseconds: an expiry in the past is pruned by the next write, which is what this also checks.
          const now = yield* Clock.currentTimeMillis
          const approved = plan('a1', now, now + 600_000, [target('claude', '2.1.314', '2.1.400', 'f1')])
          const stale = plan('b2', now - 10, now - 1, [target('codex', '0.159.2', '0.160.0', 'f2')])

          const first = yield* connection(file)
          yield* first.keep({ plan: approved, targetVersion: '2.1.400' })
          yield* first.keep({ plan: stale, targetVersion: null })

          // A second connection is what the next `notre` run opens: the approval is still there, with its targets intact.
          const second = yield* connection(file)
          const found = yield* second.get('a1')
          assert.isTrue(Option.isSome(found))
          assert.deepEqual(Option.isSome(found) ? found.value.plan.targets : [], approved.targets)
          assert.strictEqual(Option.isSome(found) ? found.value.targetVersion : undefined, '2.1.400')
          assert.isTrue(Option.isNone(yield* second.get('nope')))

          // Keeping another plan drops the expired one: an approval nobody can use is not kept.
          yield* second.keep({ plan: plan('c3', now + 1, now + 600_000, [target('claude', '2.1.314', '2.1.500', 'f3')]), targetVersion: null })
          assert.isTrue(Option.isNone(yield* second.get('b2')))
          assert.isTrue(Option.isSome(yield* second.get('a1')))
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    10_000,
  )
})
