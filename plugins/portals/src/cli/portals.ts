import { Caller, defineCliCommand, failure, Output } from '@maocode/cli-plugin'
import { Effect, Schema, Stream } from 'effect'
import { portalsAttach } from '../contracts.ts'

/** A flag value that may be absent: the stream's input Schema has an optional `port`. */
const portInput = (port: number | undefined) => (port === undefined ? {} : { port })

/**
 * `mao portals attach`: serve one portal on this machine through the owner installation's relay, printing the distinct
 * origin a browser opens and the loopback form for curl or Safari, then holding the listener until Ctrl-C. This is the
 * viewer side of a portal: nothing is forwarded until the owner's installation admits this one as a paired reader.
 */
const attach = (options: { readonly link: string; readonly port: number | undefined }) =>
  Effect.gen(function* () {
    const caller = yield* Caller
    const out = yield* Output
    // A disabled plugin serves no operation, and the CLI's group refusal used to say so: keep that answer, with the way
    // back to a working `mao portals attach`, instead of reporting the operation id the kernel cannot resolve.
    const events = caller.stream(portalsAttach, { link: options.link, ...portInput(options.port) }).pipe(
      Stream.catchIf(
        error => error.code === 'not_found',
        () =>
          Stream.fail(
            failure(
              'the portals plugin is built in and disabled, so mao portals is not a command',
              'Enable it: mao plugins enable portals. See what it does: mao plugins info portals.',
              'unknown_command',
            ),
          ),
      ),
    )
    yield* events.pipe(
      Stream.runForEach(event =>
        Effect.gen(function* () {
          yield* out.line(event.url)
          yield* out.status(`also at ${event.address} (curl, Safari); Ctrl-C stops it.`)
        }),
      ),
    )
  })

export const portalsAttachCommand = defineCliCommand({
  args: Schema.Struct({
    link: Schema.String.annotate({
      description: 'The `mao-portal:…` link the owner installation printed (`mao portals link <id>` there).',
    }),
  }),
  flags: Schema.Struct({
    port: Schema.optionalKey(Schema.Int.annotate({ description: 'Loopback port to listen on (default: a free one).' })),
  }),
  run: ({ args, flags }) => attach({ link: args.link, port: flags.port }),
})
