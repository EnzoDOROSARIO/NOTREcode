import { defineCliCommand, failure, Output, render, Server, type ServerTarget } from '@maocode/cli-plugin'
import { Effect, Schema } from 'effect'
import { fleetDrain } from '../contracts.ts'
import { onFleet } from './fleet.ts'

/** `mao serve` address when it is not `server.host:server.port` (after `mao serve --port 0`). */
const urlFlag = Schema.optionalKey(
  Schema.String.annotate({
    description: '`mao serve` address when it is not server.host:server.port (for example after `mao serve --port 0`).',
  }),
)

const targetOf = (flags: { readonly url?: string | undefined }): ServerTarget => (flags.url === undefined ? {} : { url: flags.url })

/** What `mao fleet drain` was asked for: the worker, the confirmation, and how long to wait (absent: the operation's default). */
interface DrainOptions {
  readonly worker: string
  readonly confirm: boolean
  readonly timeout: number | undefined
  readonly target: ServerTarget
}

/**
 * Stops placing work on a worker and waits for what it holds, then disconnects it: the maintenance step before a
 * coordinator or worker upgrade, and the one command that takes a machine out of the fleet without destroying it.
 *
 * Without `--confirm` nothing is called: draining disconnects a machine, so the refusal names the flag and the command
 * that shows what the worker is holding first.
 */
const drain = (options: DrainOptions) =>
  Effect.gen(function* () {
    const server = yield* Server
    const out = yield* Output
    if (!options.confirm)
      return yield* failure(
        `draining stops new work on ${options.worker} and disconnects it`,
        'Run it again with --confirm; `mao fleet workers` shows what it holds.',
      )
    const asked =
      options.timeout === undefined
        ? { workerId: options.worker, confirm: true as const }
        : { workerId: options.worker, confirm: true as const, timeoutMs: options.timeout }
    const drained = yield* onFleet(server.invoke(fleetDrain, asked, options.target))
    yield* render(
      drained,
      Effect.gen(function* () {
        yield* out.line(`drained ${drained.workerId}: ${drained.outstanding} still running when it closed`)
        // The machine is idle now, not gone: the join command is what brings it back, and only a fresh token prints it.
        yield* out.status(`run \`mao fleet enroll\` here for a fresh join command when that machine should serve work again`)
      }),
    )
  })

/** `mao fleet drain <worker>`: take one machine out of the fleet, waiting for the work it already holds. */
export const fleetDrainCommand = defineCliCommand({
  args: Schema.Struct({
    worker: Schema.String.annotate({ description: 'The worker id `mao fleet workers` lists.' }),
  }),
  flags: Schema.Struct({
    confirm: Schema.optionalKey(Schema.Boolean.annotate({ description: 'Required: draining stops new work on the worker and disconnects it once idle.' })),
    timeout: Schema.optionalKey(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
        description: 'Wait this long for the work it holds, in ms. Default: 600000 (ten minutes).',
      }),
    ),
    url: urlFlag,
  }),
  run: ({ args, flags }) => drain({ worker: args.worker, confirm: flags.confirm === true, timeout: flags.timeout, target: targetOf(flags) }),
})
