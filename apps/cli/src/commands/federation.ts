import {
  type FederatedOperationId,
  FederatedOperations,
  Invitation,
  ResourceIds,
  capabilitiesAccept,
  capabilitiesGrant,
  installationInfo,
} from '@maocode/federation/contracts'
import { configGet } from '@maocode/config/contracts'
import { Effect, Schema } from 'effect'
import { type Caller, withCaller } from '../caller.ts'
import { federationHome, federationOff } from '../federation-hint.ts'
import { cliErrors } from '../errors.ts'
import { formats } from '../format.ts'
import { Output, render } from '../output.ts'
import type { RemoteTarget } from '../remote-flags.ts'

const grantTtlMs = 24 * 60 * 60 * 1_000

/** The shorthand `--ops` names, in the order an invitation lists them. */
const federatedOperationNames = ['send', 'list', 'watch'] as const
type FederatedOperationName = (typeof federatedOperationNames)[number]

const operationIdOf: Record<FederatedOperationName, string> = {
  send: 'messages.send',
  list: 'messages.list',
  watch: 'messages.watch',
}

const requireFederation = (caller: Caller) =>
  Effect.gen(function* () {
    const { home } = yield* federationHome
    const found = yield* caller.invoke(configGet, { key: 'federation.enabled' }).pipe(Effect.mapError(cliErrors.renderError))
    if (found.settings[0]?.value === true) return
    return yield* Effect.fail(federationOff(home))
  })

/**
 * This installation's did:key and the URL peers reach it at; creates the key on first use. The switch is read through
 * the same caller as the identity, so `--remote` reports the server's installation and its own federation switch.
 */
const id = (target: RemoteTarget) =>
  withCaller(target, { capabilities: ['config'], pluginLoad: 'off' }, caller =>
    Effect.gen(function* () {
      yield* requireFederation(caller)
      const out = yield* Output
      const identity = yield* caller.invoke(installationInfo, {}).pipe(Effect.mapError(cliErrors.renderError))
      yield* render(
        identity,
        Effect.gen(function* () {
          yield* out.line(identity.did)
          yield* out.line(identity.url)
        }),
      )
    }),
  )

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
const share = (target: RemoteTarget, options: ShareOptions) =>
  withCaller(target, { capabilities: ['config'], pluginLoad: 'off' }, caller =>
    Effect.gen(function* () {
      yield* requireFederation(caller)
      const out = yield* Output
      const identity = yield* caller.invoke(installationInfo, {}).pipe(Effect.mapError(cliErrors.renderError))
      const resource = ResourceIds.parse(options.thread) === undefined ? ResourceIds.of({ owner: identity.did, thread: options.thread }) : options.thread
      const operations: Array<FederatedOperationId> = []
      for (const name of options.operations) {
        const operation = federatedOperationNames.find(known => known === name)
        if (operation === undefined)
          return yield* cliErrors.failure(`unknown --ops entry \`${name}\``, 'Use a comma-separated list of send, list, watch (the default is all three).')
        const operationId = operationIdOf[operation]
        if (FederatedOperations.includes(operationId)) operations.push(operationId)
      }
      if (operations.length === 0)
        return yield* cliErrors.failure('an invitation must name at least one operation', 'Pass --ops send,list,watch (the default is all three).')
      const [first, ...rest] = operations
      if (first === undefined)
        return yield* cliErrors.failure('an invitation must name at least one operation', 'Pass --ops send,list,watch (the default is all three).')
      const invitation = yield* caller
        .invoke(capabilitiesGrant, { resource, grantee: options.grantee, operations: [first, ...rest], ttlMs: grantTtlMs })
        .pipe(Effect.mapError(cliErrors.renderError))
      yield* out.line(yield* formats.compactJson(invitation))
      yield* out.status(
        `invitation for ${options.grantee} on ${resource}, valid for ${grantTtlMs / 3_600_000} h; hand it over and run on their installation: mao accept '<json>'`,
      )
    }),
  )

/**
 * One refusal for every way a pasted value is not an invitation: text that is not JSON, JSON of another shape, or a line
 * a shell cut in two. The bare Schema error would render the generic usage fallback, which names a help page instead of
 * the command that prints a good invitation.
 */
const unreadableInvitation = cliErrors.failure(
  'the invitation is not readable JSON from another installation',
  'Pass the whole JSON line `mao share` printed, in quotes, and check both installations run the same version.',
)

/** Verifies and stores an invitation received from another installation. */
const accept = (target: RemoteTarget, invitationJson: string) =>
  withCaller(target, { capabilities: ['config'], pluginLoad: 'off' }, caller =>
    Effect.gen(function* () {
      yield* requireFederation(caller)
      const out = yield* Output
      const raw = yield* formats.parseJsonPayload(invitationJson).pipe(Effect.mapError(() => unreadableInvitation))
      const invitation = yield* Schema.decodeUnknownEffect(Invitation)(raw).pipe(Effect.mapError(() => unreadableInvitation))
      yield* caller.invoke(capabilitiesAccept, invitation).pipe(Effect.mapError(cliErrors.renderError))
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
    }),
  )

/** The federation commands, grouped so the module has one export. */
export const federation = { id, share, accept }
