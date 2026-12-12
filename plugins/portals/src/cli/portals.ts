import { Caller, CliSettings, defineCliCommand, failure, Output } from '@notrecode/cli-plugin'
import { presentation } from '@notrecode/cli-plugin/presentation'
import { Effect, Schema, Stream } from 'effect'
import { portalsAttach } from '../contracts.ts'

/** A flag value that may be absent: the stream's input Schema has an optional `port`. */
const portInput = (port: number | undefined) => (port === undefined ? {} : { port })

/**
 * `notre portals attach`: serve one portal on this machine through the owner installation's relay, printing the distinct
 * origin a browser opens and the loopback form for curl or Safari, then holding the listener until Ctrl-C. This is the
 * viewer side of a portal: nothing is forwarded until the owner's installation admits this one as a paired reader.
 */
const attach = (options: { readonly link: string; readonly port: number | undefined }) =>
  Effect.gen(function* () {
    const caller = yield* Caller
    const out = yield* Output
    const settings = yield* CliSettings
    // The terminal's columns, or the 80 a phone terminal gives the CLI: a portal URL is long enough to wrap.
    const width = settings.width === undefined || settings.width <= 0 ? 80 : settings.width
    // A disabled plugin serves no operation, and the CLI's group refusal used to say so: keep that answer, with the way
    // back to a working `notre portals attach`, instead of reporting the operation id the kernel cannot resolve.
    const events = caller.stream(portalsAttach, { link: options.link, ...portInput(options.port) }).pipe(
      Stream.catchIf(
        error => error.code === 'not_found',
        () =>
          Stream.fail(
            failure(
              'the portals plugin is built in and disabled, so notre portals is not a command',
              'Enable it: notre plugins enable portals. See what it does: notre plugins info portals.',
              'unknown_command',
            ),
          ),
      ),
    )
    yield* events.pipe(
      Stream.runForEach(event =>
        Effect.gen(function* () {
          // One block per listener: the URL a browser opens, whole, then the form a script or Safari uses.
          for (const line of presentation.keyValues(
            [
              { key: 'url', value: event.url },
              { key: 'loopback', value: event.address },
            ],
            { width },
          ))
            yield* out.line(line)
          yield* out.status('Ctrl-C stops it.')
        }),
      ),
    )
  })

export const portalsAttachCommand = defineCliCommand({
  args: Schema.Struct({
    link: Schema.String.annotate({
      description: 'The `notre-portal:…` link the owner installation printed (`notre portals link <id>` there).',
    }),
  }),
  flags: Schema.Struct({
    port: Schema.optionalKey(Schema.Int.annotate({ description: 'Loopback port to listen on (default: a free one).' })),
  }),
  run: ({ args, flags }) => attach({ link: args.link, port: flags.port }),
})
