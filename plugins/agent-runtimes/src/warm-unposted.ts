import { defineOperation } from '@notrecode/kernel'
import { Option, Schema } from 'effect'
import type { Spooled } from './keeper/client.ts'

/**
 * Recovery for incident 2026-12-12-warm-unposted: a warm Claude Code session answered turns of its own (a background task
 * ended) that no run read, so they never reached the thread. Its keeper's spool still holds them, past the last line a
 * server acknowledged.
 */
const UnpostedResult = Schema.Struct({ seq: Schema.Int, preview: Schema.String })

const SessionUnposted = Schema.Struct({
  keeperId: Schema.String,
  /** The last session line a server acknowledged: a wake run started there reads what follows. */
  acked: Schema.Int,
  /** The session's CLI has ended (its spool holds the exit). */
  ended: Schema.Boolean,
  unposted: Schema.Array(UnpostedResult),
})

export const agentExternalSessionsUnposted = defineOperation({
  id: 'agent.external.sessions.unposted',
  kind: 'query',
  description:
    "The answers each warm Claude Code session printed after the last line a server read: turns the CLI started on its own (a background task ended) that never reached the thread. Reads the keepers' spools only; changes nothing. `agent.external.sessions.wake` posts them.",
  input: Schema.Struct({
    keeperId: Schema.optionalKey(Schema.String).annotate({ description: 'One session keeper (`session-…`); all of them when absent.' }),
  }),
  output: Schema.Array(SessionUnposted),
})

export const agentExternalSessionsWake = defineOperation({
  id: 'agent.external.sessions.wake',
  kind: 'mutation',
  description:
    "Posts a warm Claude Code session's unposted answers on its thread: starts a wake run from the last line a server read, which posts the next answer and follows the session's later ones while its background tasks run. Runs only when the user asked; without `confirm: true` it answers what it would start and changes nothing.",
  input: Schema.Struct({
    threadId: Schema.String,
    keeperId: Schema.String,
    confirm: Schema.Boolean.annotate({ description: 'true starts the wake run; false previews it.' }),
  }),
  output: Schema.Struct({
    runId: Schema.String,
    after: Schema.Int,
    unposted: Schema.Int,
    started: Schema.Boolean,
    /** Why nothing was started, with the next step; null when it started or would start. */
    reason: Schema.NullOr(Schema.String),
  }),
})

const decodeResult = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ type: Schema.Literal('result'), result: Schema.optionalKey(Schema.String) })),
)

/** The results a spool holds past its last acknowledged line. */
export const unpostedOf = (spool: Spooled): ReadonlyArray<typeof UnpostedResult.Type> =>
  spool.lines.flatMap(line => {
    if (line.seq <= spool.acked) return []
    const result = decodeResult(line.text)
    return Option.isSome(result) ? [{ seq: line.seq, preview: (result.value.result ?? '').slice(0, 160) }] : []
  })

/** A wake run's id: fixed by the session line it starts after, so it never starts twice. */
export const wakeRunIdOf = (wake: { readonly keeperId: string; readonly after: number }) => `wake-${wake.keeperId}-${String(wake.after)}`
