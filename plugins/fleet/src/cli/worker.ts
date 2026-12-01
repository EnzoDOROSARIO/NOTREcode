import { defineCliCommand, failure, Output } from '@maocode/cli-plugin'
import { Host, titleProcess } from '@maocode/host'
import { Config, Effect, Option, Schema, Stream } from 'effect'
import { joinWorker, workerPlatformLayer } from '../worker-main.ts'

/** A boolean flag that is off unless passed, as `--no-keep-awake` is: the daemon holds unless it is told not to. */
const toggle = (description: string) => Schema.optionalKey(Schema.Boolean.annotate({ description }))

/** Comma lists are what the flags have always taken: `--tools node,pnpm` is two entries. */
const commaList = (text: string) =>
  text
    .split(',')
    .map(each => each.trim())
    .filter(each => each !== '')

/** Resolves on SIGINT or SIGTERM, so the daemon closes its connection and the process exits cleanly. */
const whenStopped = Effect.gen(function* () {
  const host = yield* Host
  yield* Stream.merge(host.onSignal('SIGINT'), host.onSignal('SIGTERM')).pipe(Stream.runHead)
})

const defaultId = () => `worker-${crypto.randomUUID().slice(0, 8)}`

export interface JoinOptions {
  readonly url: string
  readonly token: string
  readonly id: string | undefined
  readonly slots: number
  readonly home: string | undefined
  readonly tools: ReadonlyArray<string> | undefined
  readonly labels: ReadonlyArray<string> | undefined
  readonly keepAwake: boolean
}

/** `mao worker join`'s flags, named so the mapping onto the daemon's options can be read on its own. */
const JoinFlags = Schema.Struct({
  token: Schema.optionalKey(Schema.String.annotate({ description: 'Enrollment token from `mao fleet enroll`; falls back to MAOCODE_ENROLLMENT_TOKEN.' })),
  id: Schema.optionalKey(Schema.String.annotate({ description: 'Worker id, unique per coordinator (default: a random one).' })),
  slots: Schema.optionalKey(Schema.Int.annotate({ description: 'Concurrent test processes this worker runs (default 1).' })),
  home: Schema.optionalKey(Schema.String.annotate({ description: 'Blob cache and materialized snapshots (default: under TMPDIR).' })),
  tools: Schema.optionalKey(Schema.String.annotate({ description: 'Comma-separated advertised tools (default: node).' })),
  labels: Schema.optionalKey(
    Schema.String.annotate({ description: 'Comma-separated advertised labels (`gpu,region=eu`); `fleet.run --labels` matches them.' }),
  ),
  noKeepAwake: toggle('Let this machine sleep while it works. Default: it stays awake while a shard, a command or a turn runs here.'),
})

/**
 * The flags a person typed, mapped onto the daemon's options. Exported beside the command so a test reads what
 * `--no-keep-awake` becomes without starting a worker: absent means the daemon holds, exactly as `true` means it may sleep.
 */
export const joinOptionsOf = (input: { readonly url: string; readonly token: string; readonly flags: typeof JoinFlags.Type }): JoinOptions => ({
  url: input.url,
  token: input.token,
  id: input.flags.id,
  slots: input.flags.slots ?? 1,
  home: input.flags.home,
  tools: input.flags.tools === undefined ? undefined : commaList(input.flags.tools),
  labels: input.flags.labels === undefined ? undefined : commaList(input.flags.labels),
  keepAwake: input.flags.noKeepAwake !== true,
})

/**
 * The worker daemon: dials out to the coordinator, enrolls, then serves snapshots, shards and commands until the
 * connection closes. It opens no port and needs no kernel, storage or server of its own — which is why the module
 * declares `boot: 'none'`: the CLI loads no profile around it, on this machine or on the one it dials out to.
 */
const join = (options: JoinOptions) =>
  Effect.gen(function* () {
    const out = yield* Output
    const workerId = options.id ?? defaultId()
    // The coordinator's name for this worker is what an operator matches against `fleet workers`.
    titleProcess(`mao worker ${workerId}`)
    const worker = joinWorker(
      {
        url: options.url,
        token: options.token,
        workerId,
        slots: options.slots,
        home: options.home,
        tools: options.tools,
        labels: options.labels,
        keepAwake: options.keepAwake,
      },
      {
        onJoined: out.status(`joined ${options.url} as ${workerId}`),
        onMessage: message =>
          message._tag === 'RunShard'
            ? out.status(`lease ${message.leaseId} running ${message.files.join(' ')}`)
            : message._tag === 'RunCommand'
              ? out.status(`command running ${message.command}`)
              : Effect.void,
      },
    ).pipe(Effect.provide(workerPlatformLayer))
    return yield* Effect.raceFirst(worker, Effect.scoped(whenStopped))
  })

/**
 * `--token` is the flag, `MAOCODE_ENROLLMENT_TOKEN` is how a shell hands the same token over without putting it in
 * `ps`. Neither is a parse error, because the flag is only missing once the environment has been read: this reports
 * the failure a required flag would, with the same code and hint.
 */
const tokenOf = (flag: string | undefined) =>
  Effect.gen(function* () {
    if (flag !== undefined) return flag
    const fromEnvironment = yield* Config.option(Config.String('MAOCODE_ENROLLMENT_TOKEN'))
    if (Option.isSome(fromEnvironment)) return fromEnvironment.value
    return yield* failure('Missing required flag: --token', '`mao worker join --help` lists its flags, or set MAOCODE_ENROLLMENT_TOKEN.', 'missing_required')
  })

export const workerJoinCommand = defineCliCommand({
  args: Schema.Struct({
    url: Schema.String.annotate({ description: 'Coordinator WebSocket URL from `mao fleet enroll`.' }),
  }),
  flags: JoinFlags,
  prepare: () => Effect.succeed({ boot: 'none' as const, value: undefined }),
  run: ({ args, flags }) =>
    Effect.gen(function* () {
      const token = yield* tokenOf(flags.token)
      return yield* join(joinOptionsOf({ url: args.url, token, flags }))
    }),
})
