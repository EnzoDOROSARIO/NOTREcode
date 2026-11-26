import { pairingAccept } from '@maocode/pairing/contracts'
import { Effect } from 'effect'
import { cliErrors } from '../errors.ts'
import { Output, render } from '../output.ts'
import { withCoreRuntime } from '../runtime.ts'

/** The pairing method a joined value names: a one-time link is opened, a door code is pasted. */
const methodOf = (value: string): 'link' | 'code' => (value.trim().startsWith('mao-door-1:') ? 'code' : 'link')

/**
 * `mao join <code|link>`: the other side of a pairing, and the only command that makes this installation a device of
 * someone else's. It hands the value to the pairing method that owns it — the relay's `link` (a one-time link, its
 * secret in the fragment) or `code` (a reusable door, no secret, the owner decides) — and prints who joined, never the
 * token the joiner received.
 */
export const join = (options: {
  readonly value: string
  readonly name: string
  /** Which method to use, when the value is ambiguous; absent reads it from the value. */
  readonly method?: 'link' | 'code' | undefined
}) =>
  withCoreRuntime(({ kernel, runtime }) =>
    Effect.gen(function* () {
      const out = yield* Output
      if (runtime.config.plugins.builtin.relay?.enabled !== true)
        return yield* cliErrors.failure(
          'the relay is not enabled in this installation',
          'Joining runs the pairing methods the relay plugin contributes, so enable it first: `mao plugins enable relay`. It needs no relay.url of its own.',
        )
      const method = options.method ?? methodOf(options.value)
      const accepted = yield* kernel
        .invoke(pairingAccept, { method, value: options.value.trim(), name: options.name })
        .pipe(Effect.mapError(cliErrors.renderError))
      yield* render(
        accepted,
        Effect.gen(function* () {
          yield* out.line(`${accepted.installation}\tdevice ${accepted.deviceId}\tvia ${accepted.path.kind}`)
          yield* out.status(
            `Joined ${accepted.installation} with the \`${method}\` method. Compare code ${accepted.sas} with that machine's screen: it compares before it lets this installation in, and every call it makes stays visible there. The token this installation received is not printed or stored; \`mao assist\` (lane A) is what reuses it later.`,
          )
        }),
      )
    }),
  )
