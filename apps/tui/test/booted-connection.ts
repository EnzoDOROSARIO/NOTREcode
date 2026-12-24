import * as NodeServices from '@effect/platform-node/NodeServices'
import { localConnection } from '@notrecode/sdk'
import type { Connection } from '@notrecode/sdk/client'
import { Effect } from 'effect'
import { scratchHome } from './harness.ts'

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

/**
 * The built-ins a thread's screen draws from, for `onlyBuiltins`: threads and their runs, the agent loop and its models,
 * the exposed tools the palette lists, the pairing chip, and the slash commands and status items plugins contribute. The
 * runtime, its configuration and its database stay the real ones; a test of one more plugin's screen adds that id.
 */
export const threadScreenBuiltins = ['threads', 'runs', 'models', 'agent-loop', 'mcp', 'tui-mcp', 'plugin-manager', 'ui-host'] as const

/**
 * `ids`, once a throwaway runtime with those built-ins has started and closed. Await it at the top of a test file and
 * pass the answer as `onlyBuiltins`: the first start in a process imports the distribution's entry modules and the
 * plugins' own code, seconds on a loaded host, and a file's imports are outside its tests' limits. Every later start in
 * that process, with the same code loaded, is a fraction of a second.
 */
export const loadedBuiltins = async <const Ids extends ReadonlyArray<string>>(ids: Ids): Promise<Ids> => {
  await Effect.runPromise(
    Effect.gen(function* () {
      // The SDK adds the settings plugin only where `config` asks for it.
      const connection = yield* bootedConnection({ home: yield* scratchHome({}), project: null, config: ids.includes('config'), onlyBuiltins: ids })
      yield* connection.close
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  return ids
}
