import { Caller, type CallerShape, defineCliCommand, failure, Output, render } from '@maocode/cli-plugin'
import { Effect, Schema } from 'effect'
import {
  type FederatedOperationId,
  FederatedOperations,
  Invitation,
  ResourceIds,
  capabilitiesAccept,
  capabilitiesGrant,
  installationInfo,
} from '../contracts.ts'
import { federationOff, homeOf } from './federation-off.ts'

const grantTtlMs = 24 * 60 * 60 * 1_000

/** The shorthand `--ops` names, in the order an invitation lists them. */
const federatedOperationNames = ['send', 'list', 'watch'] as const
type FederatedOperationName = (typeof federatedOperationNames)[number]

/** Every shorthand `--ops` takes, for the flag's own description and the refusal that names it. */
const operationsDefault = federatedOperationNames.join(',')

const operationIdOf: Record<FederatedOperationName, string> = {
  send: 'messages.send',
  list: 'messages.list',
  watch: 'messages.watch',
}

/**
 * What `mao federation` reads of `config.get`: the effective value of one key. The switch is read through the caller, so
 * `--remote` reports the server's own federation setting; a plugin cannot import `@maocode/config` (the cycle this move
 * removes), so the slice is decoded here and `config.get` is named by id.
 */
const ConfigAnswer = Schema.Struct({ settings: Schema.Array(Schema.Struct({ value: Schema.optionalKey(Schema.Json) })) })

/**
 * The switch naming federation off refuses the command with the one hint that turns it on, naming this installation's own
 * home. Read through the same caller as the rest, so under `--remote` it is the server's switch and the server's home.
 */
const requireFederation = (caller: CallerShape) =>
  caller.invokeEncoded('config.get', { key: 'federation.enabled' }).pipe(
    Effect.flatMap(output =>
      Schema.decodeUnknownEffect(ConfigAnswer)(output).pipe(
        Effect.mapError(() =>
          failure('config.get answered a shape this command does not know', 'Update the CLI so its contracts match the runtime, then retry.'),
        ),
      ),
    ),
    Effect.flatMap(found => (found.settings[0]?.value === true ? Effect.void : Effect.flatMap(homeOf(caller), home => Effect.fail(federationOff(home))))),
  )

/** The profile every command of this group boots: the switch and the installation's own key, no plugin files. */
const prepare = () => Effect.succeed({ pluginLoad: 'off' as const, value: undefined })

/**
 * This installation's did:key and the URL peers reach it at; creates the key on first use. The switch is read through
 * the same caller as the identity, so `--remote` reports the server's installation and its own federation switch.
 */
const id = () =>
  Effect.gen(function* () {
    const caller = yield* Caller
    yield* requireFederation(caller)
    const out = yield* Output
    const identity = yield* caller.invoke(installationInfo, {})
    yield* render(
      identity,
      Effect.gen(function* () {
        yield* out.line(identity.did)
        yield* out.line(identity.url)
      }),
    )
  })

interface ShareOptions {
  /** The thread's local id, or an owner-keyed `mao://…` resource id this installation owns. */
  readonly thread: string
  /** The participant did:key of the other installation (from `mao federation id`-adjacent `identities.ensure`). */
  readonly grantee: string
  readonly operations: ReadonlyArray<string>
}

/**
 * Signs a capability for one participant of another installation and prints the invitation as JSON. Hand it over out of
 * band; the other installation accepts it with `mao accept '<json>'`.
 */
const share = (options: ShareOptions) =>
  Effect.gen(function* () {
    const caller = yield* Caller
    yield* requireFederation(caller)
    const out = yield* Output
    const identity = yield* caller.invoke(installationInfo, {})
    const resource = ResourceIds.parse(options.thread) === undefined ? ResourceIds.of({ owner: identity.did, thread: options.thread }) : options.thread
    const operations: Array<FederatedOperationId> = []
    for (const name of options.operations) {
      const operation = federatedOperationNames.find(known => known === name)
      if (operation === undefined)
        return yield* failure(`unknown --ops entry \`${name}\``, 'Use a comma-separated list of send, list, watch (the default is all three).')
      const operationId = operationIdOf[operation]
      if (FederatedOperations.includes(operationId)) operations.push(operationId)
    }
    if (operations.length === 0)
      return yield* failure('an invitation must name at least one operation', 'Pass --ops send,list,watch (the default is all three).')
    const [first, ...rest] = operations
    if (first === undefined) return yield* failure('an invitation must name at least one operation', 'Pass --ops send,list,watch (the default is all three).')
    const invitation = yield* caller.invoke(capabilitiesGrant, { resource, grantee: options.grantee, operations: [first, ...rest], ttlMs: grantTtlMs })
    yield* out.line(JSON.stringify(invitation))
    yield* out.status(
      `invitation for ${options.grantee} on ${resource}, valid for ${grantTtlMs / 3_600_000} h; hand it over and run on their installation: mao accept '<json>'`,
    )
  })

/**
 * One refusal for every way a pasted value is not an invitation: text that is not JSON, JSON of another shape, or a line
 * a shell cut in two. The bare Schema error would render the generic usage fallback, which names a help page instead of
 * the command that prints a good invitation.
 */
const unreadableInvitation = failure(
  'the invitation is not readable JSON from another installation',
  'Pass the whole JSON line `mao share` printed, in quotes, and check both installations run the same version.',
)

/** Verifies and stores an invitation received from another installation. */
const accept = (invitationJson: string) =>
  Effect.gen(function* () {
    const caller = yield* Caller
    yield* requireFederation(caller)
    const out = yield* Output
    const invitation = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Invitation))(invitationJson).pipe(Effect.mapError(() => unreadableInvitation))
    yield* caller.invoke(capabilitiesAccept, invitation)
    yield* render(
      invitation,
      Effect.gen(function* () {
        yield* out.line(invitation.capability.capability.resource)
        yield* out.line(invitation.host.record.url)
      }),
    )
    yield* out.status(
      `accepted; a participant whose key lives here can now call ${invitation.capability.capability.operations.join(', ')} on that resource until ${new Date(
        invitation.capability.capability.expiresAt,
      ).toISOString()}`,
    )
  })

export const federationIdCommand = defineCliCommand({
  args: Schema.Struct({}),
  flags: Schema.Struct({}),
  prepare,
  run: () => id(),
})

export const federationShareCommand = defineCliCommand({
  args: Schema.Struct({
    thread: Schema.String.annotate({ description: 'Thread id (or owner-keyed mao:// resource id) this installation hosts.' }),
  }),
  flags: Schema.Struct({
    with: Schema.String.annotate({ description: "The other participant's did:key (mao ops run identities.ensure on their installation)." }),
    ops: Schema.optionalKey(Schema.String.annotate({ description: `Comma-separated operations: ${operationsDefault}.` })),
  }),
  prepare,
  run: ({ args, flags }) =>
    share({
      thread: args.thread,
      grantee: flags.with,
      operations: (flags.ops ?? operationsDefault)
        .split(',')
        .map(operation => operation.trim())
        .filter(operation => operation.length > 0),
    }),
})

export const federationAcceptCommand = defineCliCommand({
  args: Schema.Struct({
    invitation: Schema.String.annotate({ description: 'The invitation JSON `mao share` printed.' }),
  }),
  flags: Schema.Struct({}),
  prepare,
  run: ({ args }) => accept(args.invitation),
})
