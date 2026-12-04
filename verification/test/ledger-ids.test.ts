import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { checks } from '../src/checks/index.ts'

/**
 * A check that skips sends its claim back to the ledger row it names (`report.ts`): that row has to exist in
 * plans/17-verification-debt.md, or a skipped check points at nothing.
 */
describe('periodic checks', () => {
  it.effect('name ledger rows that exist in plans/17', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const ledger = yield* fs.readFileString(path.resolve(import.meta.dirname, '../../plans/17-verification-debt.md'))
      const rows = new Set([...ledger.matchAll(/^\| ([^ |]+) +\|/gmu)].map(match => match[1]))
      const missing = checks.flatMap(check => check.ledger.split(', ').flatMap(id => (rows.has(id) ? [] : [`${check.id} → ${id}`])))
      assert.deepStrictEqual(missing, [])
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
