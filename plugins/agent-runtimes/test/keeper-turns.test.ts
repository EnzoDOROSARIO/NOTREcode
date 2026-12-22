import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { KeeperTurns } from '../src/keeper/turns.ts'

describe('KeeperTurns', () => {
  it.effect('handOver marks every live turn of one keeper and returns all their runs', () =>
    Effect.sync(() => {
      const keeperId = 'session-shared-handover-test'
      KeeperTurns.hold({ keeperId, runId: 'run-first', session: true })
      KeeperTurns.hold({ keeperId, runId: 'run-second', session: true })

      assert.deepStrictEqual(
        [...KeeperTurns.handOver()].sort(),
        ['run-first', 'run-second'],
        'a session keeper with two live turns handed over only the last one',
      )
    }),
  )
})
