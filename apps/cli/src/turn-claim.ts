import type { CallerClaim } from '@notrecode/transport/caller-claim'
import { Config, Effect, FileSystem, Option, Schema } from 'effect'

/**
 * Who runs this command, when an agent turn's shell does. One rule for both ways a command goes: a call in this process
 * runs as the turn's agent (`./runtime.ts`), a call to a server names it with the call (`ServerTarget.caller`).
 */

const variable = (name: string) => Config.option(Config.String(name)).pipe(Effect.orElseSucceed(() => Option.none<string>()))

/** The turn whose shell this is: its thread, and the agent a native turn exports. */
export interface ShellTurn {
  readonly thread: string
  readonly agent: string | undefined
}

/** One call by operation id, with its encoded input and answer. */
type Ask<E, R> = (operation: string, input: { readonly thread: string }) => Effect.Effect<Schema.Json, E, R>

const ThreadAgent = Schema.Struct({ id: Schema.String })

/** An agent nothing could name: what the server refuses an agent, it still refuses this one. */
const unnamedAgent = 'agent:unknown'

export class TurnClaim {
  /**
   * The turn around this command (`NOTRE_THREAD_ID`), `undefined` in a person's shell. A command on another home than the
   * turn's (`NOTRE_HOME`) is a person's too: in the scratch installation an agent starts for a check, that thread and
   * agent are nobody.
   */
  static readonly turn = Effect.fn('cli shell turn')(function* (home: string) {
    const thread = yield* variable('NOTRE_THREAD_ID')
    if (Option.isNone(thread)) return undefined
    const turnHome = yield* variable('NOTRE_HOME')
    if (Option.isSome(turnHome)) {
      const fs = yield* FileSystem.FileSystem
      // Two spellings of one folder (a link in the path) are the same home.
      const real = (folder: string) => fs.realPath(folder).pipe(Effect.orElseSucceed(() => folder))
      if ((yield* real(turnHome.value)) !== (yield* real(home))) return undefined
    }
    const turn: ShellTurn = { thread: thread.value, agent: Option.getOrUndefined(yield* variable('NOTRE_AGENT_ID')) }

    return turn
  })

  /**
   * The participant id of a thread's own agent, `None` when nothing names one. The one place that knows which operation
   * answers this; `ask` is how the caller reaches it, its own kernel or a server.
   */
  static readonly agentOf = <E, R>(thread: string, ask: Ask<E, R>): Effect.Effect<Option.Option<string>, never, R> =>
    ask('agents.ofThread', { thread }).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(ThreadAgent)),
      Effect.map(agent => `agent:${agent.id}`),
      Effect.option,
    )

  /**
   * What a call to a server says about this turn. A shell that carries the thread alone asks the server once whose thread
   * it is; when that names nobody the call still goes as an agent, never as the person. On a paired server
   * (`elsewhere`) the thread means nothing, so only the agent travels.
   */
  static readonly claim = <E, R>(options: {
    readonly turn: ShellTurn
    readonly elsewhere: boolean
    /** Asks that server, as the caller given. */
    readonly askAs: (caller: CallerClaim) => Ask<E, R>
  }): Effect.Effect<Effect.Effect<CallerClaim, never, R>> => {
    const { agent, thread } = options.turn
    if (options.elsewhere) return Effect.succeed(Effect.succeed({ agent: agent ?? unnamedAgent }))
    if (agent !== undefined) return Effect.succeed(Effect.succeed({ agent, thread }))
    return Effect.cached(
      TurnClaim.agentOf(thread, options.askAs({ agent: unnamedAgent, thread })).pipe(
        Effect.map(named => ({ agent: Option.getOrElse(named, () => unnamedAgent), thread })),
      ),
    )
  }
}
