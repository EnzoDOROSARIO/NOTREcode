import {
  contribute,
  CurrentInvocation,
  definePlugin,
  type InvokeError,
  Kernel,
  type OperationDef,
  OperationDenied,
  type StreamKind,
  type UnaryKind,
  Verdict,
  WireError,
} from '@maocode/kernel'
import { Effect, Option, PubSub, Schema, Stream } from 'effect'
import { SecureRandom } from 'effect/crypto'
import { HttpClient, HttpClientRequest } from 'effect/http'
import {
  capabilitiesAccept,
  capabilitiesGrant,
  capabilitiesRevoke,
  type Capability,
  FederatedRequest,
  type FederatedOperationId,
  FederationError,
  hostingExport,
  hostingImport,
  type HostRecord,
  HostUnreachable,
  InvalidRecord,
  type Message,
  messagesList,
  messagesSend,
  messagesWatch,
  ownerDidOf,
  ResourceMoved,
  resourcesAnnounce,
  resourcesResolve,
  type SignedCapability,
  SignedBundle,
  type SignedHostRecord,
  type ThreadBundle,
  threadsCreate,
  UnknownResource,
} from './contracts.ts'
import { KeyIdentities } from './identity.ts'
import { LocalInstallation, ThreadEvents, ThreadStore } from './services.ts'
import { RequestPayload, StreamLine } from './wire.ts'

const maxMoveHops = 3

const decodeWireError = Schema.decodeUnknownEffect(WireError)
const decodeStreamLine = Schema.decodeUnknownEffect(Schema.fromJsonString(StreamLine))
const decodeFederationError = Schema.decodeUnknownEffect(Schema.toCodecJson(FederationError))
const decodeMessage = Schema.decodeUnknownEffect(Schema.toCodecJson(messagesWatch.output))
const encodePayload = Schema.encodeSync(RequestPayload)

/** Returns why the capability does not authorize the call, or undefined. Needs only the owner key in the resource id. */
export const capabilityDenial = (options: {
  readonly identities: KeyIdentities['Service']
  readonly signed: SignedCapability
  readonly resource: string
  readonly grantee: string
  readonly operation: FederatedOperationId
  readonly now: number
}): Effect.Effect<string | undefined> =>
  Effect.gen(function* () {
    const capability = options.signed.capability
    const owner = ownerDidOf(options.resource)
    if (capability.resource !== options.resource) return 'capability is for another resource'
    if (owner === undefined || capability.issuer !== owner) return 'capability was not issued by the resource owner'
    if (!(yield* options.identities.verify({ did: capability.issuer, payload: capability, signature: options.signed.signature })))
      return 'capability signature is invalid'
    if (capability.grantee !== options.grantee) return 'capability was granted to another participant'
    if (!capability.operations.includes(options.operation)) return `capability does not include ${options.operation}`
    if (capability.expiresAt <= options.now) return 'capability expired; ask the owner for a new invitation'
    return undefined
  })

const verifyHostRecord = (identities: KeyIdentities['Service'], signed: SignedHostRecord): Effect.Effect<HostRecord, InvalidRecord> =>
  Effect.gen(function* () {
    const owner = ownerDidOf(signed.record.resource)
    if (owner === undefined || !(yield* identities.verify({ did: owner, payload: signed.record, signature: signed.signature }))) {
      return yield* new InvalidRecord({ reason: `host record for ${signed.record.resource} is not signed by its owner key; discard it and re-resolve` })
    }
    return signed.record
  })

const toHostUnreachable = (url: string) => (error: { readonly message: string }) => new HostUnreachable({ url, reason: error.message })

/** A remote failure as the caller would have seen it locally: the operation's own error, or the kernel error tagged with the remote host. */
const fromWire = (error: WireError, host: HostRecord): Effect.Effect<never, FederationError | InvokeError> => {
  if (error._tag === 'OperationFailed') return Effect.flatMap(Effect.mapError(decodeFederationError(error.error), toHostUnreachable(host.url)), Effect.fail)
  if (error._tag === 'OperationDenied')
    return Effect.fail(new OperationDenied({ operationId: error.operationId, reason: error.reason, by: `${host.installation}:${error.by}` }))
  return Effect.fail(error)
}

/**
 * Makes resource location transparent: callers invoke `messages.*` with a resource id; this plugin decides
 * whether the local writer handles it or a signed request goes to the current host.
 */
export const federationPlugin = definePlugin({
  id: 'federation',
  version: '0.0.0',
  operations: [capabilitiesGrant, capabilitiesRevoke, capabilitiesAccept, resourcesAnnounce, resourcesResolve, hostingExport, hostingImport],
  setup: Effect.gen(function* () {
    const store = yield* ThreadStore
    const local = yield* LocalInstallation
    const self = local.identity
    const events = yield* ThreadEvents
    const client = yield* HttpClient.HttpClient
    const identities = yield* KeyIdentities
    const random = yield* SecureRandom.SecureRandom

    const signHostRecord = (record: HostRecord): Effect.Effect<SignedHostRecord> => Effect.map(self.sign(record), signature => ({ record, signature }))

    const requireOwner = (resource: string) =>
      ownerDidOf(resource) === self.did
        ? Effect.void
        : Effect.fail(new UnknownResource({ resource, reason: 'only the owner installation can do this; ask the owner' }))

    const announce = (signed: SignedHostRecord) =>
      Effect.gen(function* () {
        const record = yield* verifyHostRecord(identities, signed)
        const known = yield* store.hostRecord(record.resource)
        if (known !== undefined && known.record.version > record.version) return
        if (known !== undefined && known.record.version === record.version && known.signature !== signed.signature) {
          return yield* new InvalidRecord({ reason: `conflicting host records at version ${record.version}; the owner must issue a newer one` })
        }
        yield* store.saveHostRecord(signed)
      })

    const signedRequest = <I>(options: {
      readonly operation: OperationDef<I, unknown, FederationError, UnaryKind | StreamKind>
      readonly input: I & { readonly resource: string }
      readonly host: HostRecord
    }) =>
      Effect.gen(function* () {
        const invocation = yield* CurrentInvocation
        const participant = invocation.participant
        const resource = options.input.resource
        const signer = yield* store.identityByDid(participant.id)
        if (signer === undefined) {
          return yield* new OperationDenied({
            operationId: options.operation.id,
            reason: `participant ${participant.id} holds no key on this installation; act as a participant created here`,
            by: 'federation',
          })
        }
        const capability = yield* store.heldCapability({ resource, grantee: participant.id })
        if (capability === undefined) {
          return yield* new OperationDenied({
            operationId: options.operation.id,
            reason: `no capability for ${resource}; ask its owner for an invitation`,
            by: 'federation',
          })
        }
        const payload = encodePayload({
          operation: options.operation.id,
          input: yield* Schema.encodeEffect(Schema.toCodecJson(options.operation.input))(options.input).pipe(Effect.orDie),
          participant: { id: participant.id, kind: participant.kind, installation: participant.installation ?? self.did },
          capability,
          audience: options.host.installation,
          correlationId: invocation.correlationId,
          nonce: yield* random.uuidV4(),
          issuedAt: Date.now(),
        })
        return { payload, signature: yield* signer.sign(payload) }
      })

    const post = (options: { readonly host: HostRecord; readonly path: string; readonly body: unknown }) => {
      const url = `${options.host.url}${options.path}`
      return client
        .execute(HttpClientRequest.post(url).pipe(HttpClientRequest.bodyJsonUnsafe(options.body)))
        .pipe(
          Effect.mapError(toHostUnreachable(url)),
          Effect.withSpan('federation request', { attributes: { path: options.path, host: options.host.installation } }),
        )
    }

    const rejectIfFederated = (location: { readonly host: SignedHostRecord }, resource: string) =>
      Effect.flatMap(Effect.serviceOption(FederatedRequest), request =>
        // Never proxy a peer's call onward: the peer must follow the owner-signed redirect itself.
        Option.isSome(request) ? Effect.fail(new ResourceMoved({ resource, host: location.host })) : Effect.void,
      )

    /** Unary forwarding: follows owner-signed `ResourceMoved` redirects, never trusts an unsigned one. */
    const forwardUnary = <I extends { readonly resource: string }, O>(options: {
      readonly operation: OperationDef<I, O, FederationError, UnaryKind>
      readonly input: I
      readonly local: () => Effect.Effect<O, FederationError | InvokeError, Kernel>
    }) =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const resource = options.input.resource
        for (let hop = 0; hop < maxMoveHops; hop++) {
          const location = yield* kernel.invoke(resourcesResolve, { resource })
          if (location._tag === 'Local') return yield* options.local()
          yield* rejectIfFederated(location, resource)
          const host = location.host.record
          const body = yield* signedRequest({ operation: options.operation, input: options.input, host })
          const response = yield* post({ host, path: '/federation/call', body })
          const json = yield* response.json.pipe(Effect.mapError(toHostUnreachable(host.url)))
          if (response.status === 200)
            return yield* Schema.decodeUnknownEffect(Schema.toCodecJson(options.operation.output))(json).pipe(Effect.mapError(toHostUnreachable(host.url)))
          const error = yield* decodeWireError(json).pipe(
            Effect.mapError(toHostUnreachable(host.url)),
            Effect.flatMap(error => fromWire(error, host)),
            Effect.flip,
          )
          if (error._tag !== 'ResourceMoved') return yield* Effect.fail(error)
          yield* kernel.invoke(resourcesAnnounce, error.host)
        }
        return yield* new HostUnreachable({ url: resource, reason: `moved more than ${maxMoveHops} times in one call; retry later` })
      })

    const capabilityGuard = (operation: FederatedOperationId) => (input: { readonly resource: string }) =>
      Effect.gen(function* () {
        const request = yield* Effect.serviceOption(FederatedRequest)
        if (Option.isNone(request)) return Verdict.allow
        const invocation = yield* CurrentInvocation
        const denial = yield* capabilityDenial({
          identities: identities,
          signed: request.value.capability,
          resource: input.resource,
          grantee: invocation.participant.id,
          operation,
          now: Date.now(),
        })
        if (denial !== undefined) return Verdict.deny(denial)
        if (yield* store.isRevoked(request.value.capability.capability.id))
          return Verdict.deny('capability was revoked by the owner; ask the owner for a new invitation')
        return Verdict.allow
      })

    return [
      contribute(threadsCreate).finalize({
        name: 'sign-host-record',
        map: output =>
          signHostRecord({ resource: output.resource, installation: self.did, url: local.url, version: 1, issuedAt: Date.now() }).pipe(
            Effect.flatMap(store.saveHostRecord),
            Effect.as(output),
          ),
      }),

      contribute(resourcesResolve).impl({
        name: 'store',
        strength: 'default',
        run: input =>
          Effect.gen(function* () {
            const thread = yield* store.thread(input.resource)
            if (thread !== undefined && thread.movedTo === undefined) return { _tag: 'Local' as const }
            if (thread?.movedTo !== undefined) return { _tag: 'Remote' as const, host: thread.movedTo }
            const known = yield* store.hostRecord(input.resource)
            if (known === undefined)
              return yield* new UnknownResource({ resource: input.resource, reason: 'no known host; accept an invitation from its owner first' })
            if (known.record.installation === self.did) return { _tag: 'Local' as const }
            return { _tag: 'Remote' as const, host: known }
          }),
      }),

      contribute(resourcesAnnounce).impl({ name: 'verify', strength: 'default', run: announce }),

      contribute(capabilitiesGrant).impl({
        name: 'sign',
        strength: 'default',
        run: input =>
          Effect.gen(function* () {
            yield* requireOwner(input.resource)
            const host = yield* store.hostRecord(input.resource)
            if (host === undefined)
              return yield* new UnknownResource({ resource: input.resource, reason: 'no host record; create the thread on this installation first' })
            const capability: Capability = {
              id: yield* random.uuidV4(),
              resource: input.resource,
              issuer: self.did,
              grantee: input.grantee,
              operations: input.operations,
              expiresAt: Date.now() + input.ttlMs,
            }
            return { capability: { capability, signature: yield* self.sign(capability) }, host }
          }),
      }),

      contribute(capabilitiesRevoke).impl({
        name: 'local',
        strength: 'default',
        run: input => store.revoke({ resource: input.resource, capabilityId: input.capabilityId }),
      }),

      contribute(capabilitiesAccept).impl({
        name: 'verify',
        strength: 'default',
        run: invitation =>
          Effect.gen(function* () {
            const capability = invitation.capability.capability
            const denial = yield* capabilityDenial({
              identities: identities,
              signed: invitation.capability,
              resource: capability.resource,
              grantee: capability.grantee,
              operation: capability.operations[0] ?? 'messages.send',
              now: Date.now(),
            })
            if (denial !== undefined) return yield* new InvalidRecord({ reason: denial })
            if (invitation.host.record.resource !== capability.resource)
              return yield* new InvalidRecord({ reason: 'invitation host record names another resource' })
            yield* announce(invitation.host)
            yield* store.holdCapability(invitation.capability)
          }),
      }),

      contribute(hostingExport).impl({
        name: 'handoff',
        strength: 'default',
        run: input =>
          Effect.gen(function* () {
            yield* requireOwner(input.resource)
            const thread = yield* store.thread(input.resource)
            if (thread === undefined || thread.movedTo !== undefined) {
              return yield* new UnknownResource({ resource: input.resource, reason: 'only the current host can export; export from where it is hosted' })
            }
            const current = yield* store.hostRecord(input.resource)
            const host = yield* signHostRecord({
              resource: input.resource,
              installation: input.to.installation,
              url: input.to.url,
              version: (current?.record.version ?? 0) + 1,
              issuedAt: Date.now(),
            })
            // Fence first: from here on this installation refuses writes, so there is never a second writer.
            yield* store.markMoved({ resource: input.resource, host })
            const latest = yield* store.thread(input.resource)
            const bundle: ThreadBundle = {
              host,
              title: thread.title,
              nextSeq: latest?.nextSeq ?? thread.nextSeq,
              messages: yield* store.listMessages({ resource: input.resource }),
              revoked: yield* store.revokedFor(input.resource),
            }
            const signed = { bundle, signature: yield* self.sign(bundle) }
            yield* post({ host: host.record, path: '/federation/import', body: Schema.encodeSync(SignedBundle)(signed) }).pipe(
              Effect.flatMap(response =>
                response.status === 204 ? Effect.void : Effect.fail(new HostUnreachable({ url: input.to.url, reason: `import answered ${response.status}` })),
              ),
              // The new host did not take over: lift the fence so this installation stays the writer.
              Effect.tapError(() => store.markMoved({ resource: input.resource, host: undefined })),
            )
            yield* store.saveHostRecord(host)
            yield* PubSub.publish(events, { _tag: 'Moved', error: new ResourceMoved({ resource: input.resource, host }) })
            return signed
          }),
      }),

      contribute(hostingImport).impl({
        name: 'adopt',
        strength: 'default',
        run: signed =>
          Effect.gen(function* () {
            const record = yield* verifyHostRecord(identities, signed.bundle.host)
            const owner = ownerDidOf(record.resource)
            if (owner === undefined || !(yield* identities.verify({ did: owner, payload: signed.bundle, signature: signed.signature }))) {
              return yield* new InvalidRecord({ reason: 'bundle is not signed by the resource owner' })
            }
            if (record.installation !== self.did) return yield* new InvalidRecord({ reason: 'bundle hands the thread to another installation' })
            yield* announce(signed.bundle.host)
            yield* store.importThread(signed.bundle)
          }),
      }),

      contribute(messagesSend).admit({ name: 'capability', guard: capabilityGuard('messages.send') }),
      contribute(messagesList).admit({ name: 'capability', guard: capabilityGuard('messages.list') }),
      contribute(messagesWatch).admit({ name: 'capability', guard: capabilityGuard('messages.watch') }),

      contribute(messagesSend).impl({
        name: 'route',
        run: (input, previous) =>
          forwardUnary({
            operation: messagesSend,
            input,
            local: () => Option.match(previous, { onNone: () => Effect.die('threads-local is missing'), onSome: next => next(input) }),
          }),
      }),
      contribute(messagesList).impl({
        name: 'route',
        run: (input, previous) =>
          forwardUnary({
            operation: messagesList,
            input,
            local: () => Option.match(previous, { onNone: () => Effect.die('threads-local is missing'), onSome: next => next(input) }),
          }),
      }),
      contribute(messagesWatch).impl({
        name: 'route',
        run: (input, previous) => {
          let lastSeq = input.after ?? 0
          const attempt = (hop: number): Stream.Stream<Message, FederationError | InvokeError, Kernel> =>
            Stream.unwrap(
              Effect.gen(function* () {
                const kernel = yield* Kernel
                const location = yield* kernel.invoke(resourcesResolve, { resource: input.resource })
                const resumed = { ...input, after: lastSeq }
                if (location._tag === 'Local')
                  return Option.match(previous, { onNone: () => Stream.die('threads-local is missing'), onSome: next => next(resumed) })
                yield* rejectIfFederated(location, input.resource)
                const host = location.host.record
                const body = yield* signedRequest({ operation: messagesWatch, input: resumed, host })
                const response = yield* post({ host, path: '/federation/watch', body })
                if (response.status !== 200) {
                  const json = yield* response.json.pipe(Effect.mapError(toHostUnreachable(host.url)))
                  return yield* decodeWireError(json).pipe(
                    Effect.mapError(toHostUnreachable(host.url)),
                    Effect.flatMap(error => fromWire(error, host)),
                  )
                }
                return response.stream.pipe(
                  Stream.mapError(toHostUnreachable(host.url)),
                  Stream.decodeText,
                  Stream.splitLines,
                  Stream.filter(line => line.length > 0),
                  Stream.mapEffect(line => Effect.mapError(decodeStreamLine(line), toHostUnreachable(host.url))),
                  Stream.mapEffect(line =>
                    line._tag === 'Output' ? Effect.mapError(decodeMessage(line.output), toHostUnreachable(host.url)) : fromWire(line, host),
                  ),
                )
              }),
            ).pipe(
              Stream.tap(message =>
                Effect.sync(() => {
                  lastSeq = message.seq
                }),
              ),
              Stream.catchTag('ResourceMoved', error =>
                hop + 1 >= maxMoveHops
                  ? Stream.fail(error)
                  : Stream.unwrap(
                      Effect.gen(function* () {
                        const kernel = yield* Kernel
                        yield* kernel.invoke(resourcesAnnounce, error.host)
                        return attempt(hop + 1)
                      }),
                    ),
              ),
            )
          return attempt(0)
        },
      }),
    ]
  }),
})
