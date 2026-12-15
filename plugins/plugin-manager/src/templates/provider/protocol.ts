import { Option, Schema } from 'effect'
import { identity } from './identity.ts'

/**
 * The adapter for one CLI, in the shape `@notrecode/agent-runtimes` drives and `@notrecode/agent-runtime-contracts/protocol`
 * describes as `ExternalProtocol`: the arguments one turn passes, what goes to the CLI's stdin (nothing, when the prompt
 * is an argument), a model label for usage, and a decoder for each stdout line. The contract suite
 * `protocolCases` in `@notrecode/agent-runtime-contracts/testing` is what every adapter passes, and this plugin's own
 * test runs the same cases without that package, so the adapter is proven before it is installed.
 */

/**
 * One thing this CLI's stream can say, in the normalized vocabulary the runtime records: a session to resume, text to
 * post, or a failed turn. The full set is `ExternalEvent` in `@notrecode/agent-runtime-contracts/events`; a protocol returns only
 * the events its own CLI can produce.
 */
export type AdapterEvent = { readonly _tag: 'Session'; readonly sessionId: string } | { readonly _tag: 'Text'; readonly text: string }

/** The one line shape this CLI prints: newline-delimited JSON, one object per event. */
const Line = Schema.Struct({
  session: Schema.optionalKey(Schema.String),
  text: Schema.optionalKey(Schema.String),
})
const decodeLine = Schema.decodeUnknownOption(Schema.fromJsonString(Line))

/** What one turn passes the CLI when it builds its arguments. */
export interface AdapterTurn {
  readonly prompt: string
  /** The CLI session a follow-up turn resumes, or null for a fresh one. */
  readonly sessionId: string | null
  /** The thread lets tools run unasked: only then may an adapter pass its own auto-approve flag. */
  readonly fullAccess: boolean
}

export const protocol = {
  id: identity.id,
  binary: identity.binary,
  defaultModel: identity.defaultModel,
  args: (turn: AdapterTurn): ReadonlyArray<string> => [
    '--print',
    turn.prompt,
    ...(turn.sessionId === null ? [] : ['--resume', turn.sessionId]),
    ...(turn.fullAccess ? ['--yes'] : []),
  ],
  /** The prompt already rides in the arguments, so nothing is written to the child's stdin. */
  stdin: (_prompt: string): string | null => null,
  /**
   * One stdout line to the events it carries. A line this adapter does not know — a log line, an empty one — is no
   * event: the runtime counts it as unhandled and moves on, it never fails the turn.
   */
  parseLine: (line: string): Option.Option<ReadonlyArray<AdapterEvent>> =>
    Option.map(decodeLine(line), (value): ReadonlyArray<AdapterEvent> => [
      ...(value.session === undefined ? [] : [{ _tag: 'Session', sessionId: value.session } satisfies AdapterEvent]),
      ...(value.text === undefined ? [] : [{ _tag: 'Text', text: value.text } satisfies AdapterEvent]),
    ]),
}
