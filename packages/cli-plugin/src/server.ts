import type { OperationDef, UnaryKind } from '@maocode/kernel'
import { Context, type Effect } from 'effect'
import type { CliFailure } from './errors.ts'

/** Where a server call goes: this installation's own `mao serve`, or the address the command's flag named. */
export interface ServerTarget {
  /** A `mao serve` address when it is not `server.host:server.port` (for example after `mao serve --port 0`). */
  readonly url?: string | undefined
  /** A server `mao servers add` paired: its address and its own token, never this installation's first one. */
  readonly server?: string | undefined
}

/**
 * The installation's running `mao serve`, for a command whose work is not this process's to do: `mao fleet enroll` issues
 * a token on the coordinator the server hosts, so it runs the call there, once, on the installation that holds it.
 *
 * A command reaches for it after declaring `remote.url` in its manifest, which is also why it can name the server itself
 * (`--url`) and offers no `--remote`: the work is the running server's, not something a local kernel could answer.
 */
export interface ServerShape {
  readonly invoke: <I, O, E>(operation: OperationDef<I, O, E, UnaryKind>, input: I, target?: ServerTarget) => Effect.Effect<O, CliFailure>
}

export class Server extends Context.Service<Server, ServerShape>()('maocode/cli/Server') {}
