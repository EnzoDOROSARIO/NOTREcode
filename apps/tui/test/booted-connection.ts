import { localConnection } from '@notrecode/sdk'
import type { Connection } from '@notrecode/sdk/client'
import { Effect } from 'effect'

/**
 * `localConnection` with its runtime already started. The connection starts on its first call, and loading the built-ins
 * takes seconds the first time in a process. A TUI opened on a connection that has not started spends that time inside
 * its first ten-second frame wait, so a loaded host fails the test before the screen it is about was drawn.
 */
export const bootedConnection = (options: Parameters<typeof localConnection>[0]): Effect.Effect<Connection> => {
  const connection = localConnection(options)
  return connection.participant.pipe(
    Effect.as(connection),
    Effect.onError(() => connection.close),
  )
}
