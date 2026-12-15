import { threadsList } from '@notrecode/threads/contracts'
import type { KernelClient } from '@notrecode/web-plugin/client'
import { type Context, Effect, Option, Schema } from 'effect'
import { SetupAddress } from './setup-address.ts'

type Kernel = Context.Service.Shape<typeof KernelClient>

/**
 * A brand-new installation's first visit opens the setup page (`?setup`) by itself, as Linear's and Raycast's first launch
 * open their onboarding; leaving that page once, skipped or finished, ends it for every browser. The state is the
 * installation's own setting (`web.setupOpens`), never this browser's storage, so a second browser or a cleared one does
 * not bring it back.
 */
const key = 'web.setupOpens'

/**
 * What `config.get` answers for the key, as much as this check reads. Called by id: config's contracts would make this
 * plugin and config import each other.
 */
const SettingRead = Schema.Struct({ settings: Schema.Array(Schema.Struct({ value: Schema.Json })) })

/**
 * Whether this page speaks for the installation's owner: an invitation's guest (`guest:<invite>:<n>`) never does, and a
 * page whose participant is not known yet is not assumed to.
 */
const owner = (participant: Option.Option<string>) => Option.exists(participant, id => !id.startsWith('guest:'))

/**
 * The page this visit draws: the setup page only for the owner's own browser on this machine, while nothing is set up and
 * no thread exists. Setup configures the installation, so an invited person never gets it, wherever they open the link.
 */
const opens = (options: {
  readonly setting: unknown
  readonly complete: boolean
  readonly threads: number
  readonly remote: boolean
  readonly owner: boolean
}) => options.owner && options.setting !== 'never' && !options.complete && !options.remote && options.threads === 0

/** Asks the installation whether this visit opens setup; a refused read keeps the shell, which is never a dead end. */
const check = (client: Kernel, options: { readonly complete: boolean; readonly remote: boolean; readonly owner: boolean }) =>
  options.complete || options.remote || !options.owner
    ? Effect.succeed(false)
    : Effect.all(
        {
          setting: client.invokeById('config.get', { key }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(SettingRead))),
          threads: client.invoke(threadsList, { limit: 1 }),
        },
        { concurrency: 'unbounded' },
      ).pipe(
        Effect.map(read =>
          opens({ setting: read.setting.settings[0]?.value, complete: false, remote: false, owner: true, threads: read.threads.threads.length }),
        ),
        Effect.orElseSucceed(() => false),
      )

/**
 * The shell's first status read hands over to the setup page when this visit opens it: the page loads again on
 * `?setup`, so the shell never draws behind it.
 */
const handOver = (client: Kernel, options: { readonly complete: boolean; readonly remote: boolean; readonly participant: Option.Option<string> }) =>
  check(client, { complete: options.complete, remote: options.remote, owner: owner(options.participant) }).pipe(
    Effect.flatMap(opens => (opens ? Effect.sync(SetupAddress.open).pipe(Effect.andThen(Effect.never)) : Effect.void)),
  )

/** Records that the setup page was left: the installation's next first visit stays on the app. */
const settle = (client: Kernel) => client.invokeById('config.set', { key, value: 'never' }).pipe(Effect.asVoid)

export class SetupFirstVisit {
  static readonly owner = owner
  static readonly opens = opens
  static readonly handOver = handOver
  static readonly settle = settle
}
