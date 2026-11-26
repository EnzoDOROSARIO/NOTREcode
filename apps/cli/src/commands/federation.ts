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
import type { RuntimeShape } from '@maocode/runtime'
import { Effect, Schema } from 'effect'
import { withCaller } from '../caller.ts'
import { cliErrors } from '../errors.ts'
import { formats } from '../format.ts'
import { Output, render } from '../output.ts'
import type { RemoteTarget } from '../remote-flags.ts'
import { withCoreRuntime } from '../runtime.ts'

const grantTtlMs = 24 * 60 * 60 * 1_000

/** The shorthand `--ops` names, in the order an invitation lists them. */
const federatedOperationNames = ['send', 'list', 'watch'] as const
type FederatedOperationName = (typeof federatedOperationNames)[number]

const operationIdOf: Record<FederatedOperationName, string> = {
  send: 'messages.send',
  list: 'messages.list',
  watch: 'messages.watch',
}

const federationOff = cliErrors.failure(
  'federation is not enabled in this installation',
  'Set "federation": { "enabled": true, "publicUrl": "http://<reachable host>:<port>" } in ~/.maocode/config.json, then start a server with `mao serve`.',
)

const requireFederation = (runtime: RuntimeShape) => (runtime.config.federation.enabled ? Effect.void : Effect.fail(federationOff))

/**
 * This installation's did:key and the URL peers reach it at; creates the key on first use. The switch is read through
 * the same caller as the identity, so `--remote` reports the server's installation and its own federation switch.
 */
const id = (target: RemoteTarget) =>
  withCaller(target, { capabilities: ['config'], pluginLoad: 'off' }, caller =>
    Effect.gen(function* () {
      const enabled = yield* caller.invoke(configGet, { key: 'federation.enabled' }).pipe(
        Effect.mapError(cliErrors.renderError),
        Effect.map(found => found.settings[0]?.value === true),
      )
      if (!enabled) return yield* Effect.fail(federationOff)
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
const share = (options: ShareOptions) =>
  withCoreRuntime(
    ({ kernel, runtime }) =>
      Effect.gen(function* () {
        yield* requireFederation(runtime)
        const out = yield* Output
        const identity = yield* kernel.invoke(installationInfo, {}).pipe(Effect.mapError(cliErrors.renderError))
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
        const invitation = yield* kernel
          .invoke(capabilitiesGrant, { resource, grantee: options.grantee, operations: [first, ...rest], ttlMs: grantTtlMs })
          .pipe(Effect.mapError(cliErrors.renderError))
        yield* out.line(yield* formats.compactJson(invitation))
        yield* out.status(
          `invitation for ${options.grantee} on ${resource}, valid for ${grantTtlMs / 3_600_000} h; hand it over and run on their installation: mao accept '<json>'`,
        )
      }),
    { pluginLoad: 'off' },
  )

/** Verifies and stores an invitation received from another installation. */
const accept = (invitationJson: string) =>
  withCoreRuntime(
    ({ kernel, runtime }) =>
      Effect.gen(function* () {
        yield* requireFederation(runtime)
        const out = yield* Output
        const raw = yield* formats.parseJsonPayload(invitationJson).pipe(Effect.mapError(cliErrors.renderError))
        const invitation = yield* Schema.decodeUnknownEffect(Invitation)(raw).pipe(
          Effect.mapError(() =>
            cliErrors.failure(
              'the invitation is not readable JSON from another installation',
              'Pass the whole JSON line `mao share` printed, in quotes, and check both installations run the same version.',
            ),
          ),
        )
        yield* kernel.invoke(capabilitiesAccept, invitation).pipe(Effect.mapError(cliErrors.renderError))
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
    { pluginLoad: 'off' },
  )

/** The federation commands, grouped so the module has one export. */
export const federation = { id, share, accept }
