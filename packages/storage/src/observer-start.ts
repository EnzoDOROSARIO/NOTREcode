import { type Kernel } from '@notrecode/kernel/kernel-service'
import { ObserverStart } from '@notrecode/kernel/plan'
import { Context, Effect, Layer } from 'effect'
import { SqlClient } from 'effect/sql'

/**
 * Observers never run in a transaction their call was made in. Those of a call that succeeded start once the outermost
 * transaction commits, and never when it rolls back: what the call wrote is not there before, or at all. Those of every
 * other event start at once, so a refusal or a failure is still heard when it is the reason for the rollback.
 */
export const sqlObserverStart: Layer.Layer<ObserverStart, never, SqlClient.SqlClient> = Layer.effect(
  ObserverStart,
  Effect.map(SqlClient.SqlClient, sql => ({
    start: (event, observers) => {
      const outside = observers.pipe(
        // SAFETY: only the transaction service is removed, and `Kernel`, all an observer needs, is another service.
        Effect.updateContext((context: Context.Context<Kernel>) => Context.omit(sql.transactionService)(context) as Context.Context<Kernel>),
        Effect.forkDetach,
        Effect.asVoid,
      )

      // `afterCommit` dies in a fiber that outlived its transaction: there is no commit left to wait for.
      return event === 'Succeeded' ? Effect.catchDefect(sql.afterCommit(outside), () => outside) : outside
    },
  })),
)
