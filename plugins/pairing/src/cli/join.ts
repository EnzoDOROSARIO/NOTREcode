import { Caller, defineCliCommand, failure, Output, render } from '@notrecode/cli-plugin'
import { Effect, Ref, Schema } from 'effect'
import { PairingCodes, pairingAccept, pairingMethods } from '../contracts.ts'

/** The pairing method a joined value names: a one-time link is opened, a door code is pasted. */
const methodOf = (value: string): 'link' | 'code' => (value.trim().startsWith('notre-door-1:') ? 'code' : 'link')

/**
 * `notre join` is the only command that makes this installation a device of someone else's, so it never reaches a server
 * (its manifest row declares `remote.localOnly`): the machine that joins is the one that keys itself.
 *
 * `notre join <code|link>`: the other side of a pairing. It hands the value to the pairing method that owns it — the
 * relay's `link` (a one-time link, its secret in the fragment) or `code` (a reusable door, no secret, the owner decides)
 * — and prints who joined, never the token the joiner received.
 *
 * The match code is printed the moment the handshake fixes it (`PairingCodes`), before the owner decides: the whole check
 * is that both people read the same code, so showing it after the answer would compare nothing.
 */
const join = (options: { readonly value: string; readonly name: string; readonly method?: 'link' | 'code' | undefined }) =>
  Effect.gen(function* () {
    const caller = yield* Caller
    const out = yield* Output
    // Joining runs the pairing methods the relay plugin contributes: an installation with the relay off says so instead
    // of answering "unknown operation".
    yield* caller.invoke(pairingMethods, {}).pipe(
      Effect.asVoid,
      Effect.catchIf(
        error => error.code === 'not_found',
        () =>
          failure(
            'the relay is not enabled in this installation',
            'Joining runs the pairing methods the relay plugin contributes, so enable it first: `notre plugins enable relay`. It needs no relay.url of its own.',
          ),
      ),
    )
    const method = options.method ?? methodOf(options.value)
    /** The code the handshake fixed, once the method reported it: never known when the caller cannot be told early. */
    const shown = yield* Ref.make<string | undefined>(undefined)
    const accepted = yield* caller.invoke(pairingAccept, { method, value: options.value.trim(), name: options.name }).pipe(
      Effect.provideService(PairingCodes, {
        show: sas =>
          Effect.andThen(
            Ref.set(shown, sas),
            out.status(
              `match code ${sas}: read it to the other person. They compare it with their screen and only then let this installation in, so a code that differs means someone is between the two machines.`,
            ),
          ),
      }),
    )
    const early = yield* Ref.get(shown)
    yield* render(
      accepted,
      Effect.gen(function* () {
        yield* out.line(`${accepted.installation}\tdevice ${accepted.deviceId}\tvia ${accepted.path.kind}`)
        yield* out.status(
          early === undefined
            ? `Joined ${accepted.installation} with the \`${method}\` method. Compare code ${accepted.sas} with that machine's screen: it compares before it lets this installation in, and every call it makes stays visible there. The token this installation received is not printed or stored; \`notre assist\` (lane A) is what reuses it later.`
            : `Joined ${accepted.installation} with the \`${method}\` method on match code ${early}, which its screen showed before it answered. The token this installation received is not printed or stored; \`notre assist\` (lane A) is what reuses it later.`,
        )
      }),
    )
  })

export const joinCommand = defineCliCommand({
  args: Schema.Struct({
    value: Schema.String.annotate({
      description: 'The `notre-door-1:` code the other machine printed (`notre get-help --method code`), or the whole pairing link `notre pair` printed.',
    }),
  }),
  flags: Schema.Struct({
    name: Schema.optionalKey(
      Schema.String.annotate({ description: 'What the other machine shows next to your code, so its owner knows who is asking. Default helper.' }),
    ),
    method: Schema.optionalKey(
      Schema.Literals(['link', 'code']).annotate({
        description: 'Which pairing method to use. Omitted: read from the value (a `notre-door-1:` code is `code`, anything else `link`).',
      }),
    ),
  }),
  run: ({ args, flags }) => join({ value: args.value, name: flags.name ?? 'helper', method: flags.method }),
})
