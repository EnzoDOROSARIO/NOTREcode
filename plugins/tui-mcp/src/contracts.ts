import { defineOperation } from '@maocode/kernel'
import { Schema } from 'effect'

/**
 * The terminal channel: a running `mao tui` pairs itself over its own authenticated connection, and the calls that
 * follow reach the terminal's own actions — the ones `apps/tui/src/app/actions.ts` declares for the palette, the keys
 * and now an agent alike. `@maocode/webmcp` does the same for a web page. Schema-only, so the terminal and a client read
 * it without loading the plugin.
 */

const Identifier = Schema.String.check(Schema.isPattern(/^[a-f0-9-]{36}$/u))

/** The exact pairing id shown in the terminal's status line; never a title, a pid, a tty or a port. */
const PairingId = Identifier.annotate({ description: 'Exact pairing id shown in the terminal’s status line. Pair the terminal first.' })

/** Why the terminal channel could not reach a terminal or one of its actions; `hint` says what to change. */
export class TuiUnavailable extends Schema.TaggedError<TuiUnavailable>()('TuiUnavailable', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/**
 * The private control plane of one `mao tui`: it opens a lease on the connection that runs it, keeps it for five
 * minutes, and the terminal revokes it on exit. Only that exact connection can close its own lease, and a lease ends
 * with the connection, the revocation, the expiry or a new plugin generation. Never contributed to the tool or CLI
 * catalog: pairing is how a terminal becomes reachable, not a command a person runs.
 */
export const tuiPairOp = defineOperation({
  id: 'tui.pair',
  kind: 'mutation',
  description:
    'Manages a short-lived pairing with a running terminal on the authenticated connection. Only that exact connection can open or revoke its pairing, and only a person’s own terminal pairs.',
  input: Schema.Union([Schema.TaggedStruct('Open', {}), Schema.TaggedStruct('Close', { pairing: PairingId })]),
  output: Schema.Union([
    Schema.TaggedStruct('Opened', { pairing: PairingId, expiresAt: Schema.Number, participant: Schema.String }),
    Schema.TaggedStruct('Done', {}),
  ]),
  error: TuiUnavailable,
})

export type TuiPairOp = typeof tuiPairOp

/** `plugins.builtin.tui.config`: the switch a person flips to keep this installation's terminals unpaired. */
export const TuiMcpOptions = Schema.Struct({
  pairing: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: 'Let a running `mao tui` pair itself, so an agent can inspect and drive its screens, threads, composer and palette actions. Default true.',
    }),
  ),
})
export type TuiMcpOptions = typeof TuiMcpOptions.Type

export const operations = [tuiPairOp] as const
