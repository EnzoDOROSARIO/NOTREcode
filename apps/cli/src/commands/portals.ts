import { portalsAttach } from '@maocode/portals/contracts'
import { Effect, Stream } from 'effect'
import { cliErrors } from '../errors.ts'
import { Output } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'

/** A flag value that may be absent: the stream's input Schema has an optional `port`. */
const portInput = (port: number | undefined) => (port === undefined ? {} : { port })

/**
 * `mao portals attach`: serve one portal on this machine through the owner installation's relay, printing the distinct
 * origin a browser opens and the loopback form for curl or Safari, then holding the listener until Ctrl-C. This is the
 * viewer side of a portal: nothing is forwarded until the owner's installation admits this one as a paired reader.
 */
const attach = (options: { readonly link: string; readonly port: number | undefined }) =>
  withCliRuntime(({ kernel }) =>
    Effect.gen(function* () {
      const out = yield* Output
      yield* kernel.stream(portalsAttach, { link: options.link, ...portInput(options.port) }).pipe(
        Stream.mapError(cliErrors.renderError),
        Stream.runForEach(event =>
          Effect.gen(function* () {
            yield* out.line(event.url)
            yield* out.status(`also at ${event.address} (curl, Safari); Ctrl-C stops it.`)
          }),
        ),
      )
    }),
  )

/** The portal commands, grouped so the module has one export. */
export const portals = { attach }
