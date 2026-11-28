import { CallerGrant, CallerOwner, CurrentInvocation, Kernel } from '@maocode/kernel'
import { Effect, Option, Schema } from 'effect'
import { Digest, SecureRandom } from 'effect/crypto'
import type { Store } from './store.ts'
import { localHost } from './contracts.ts'
import {
  ProvisionFailure,
  type ProvisionPlanInput,
  type ProvisionReceipt,
  type ProvisionState,
  defaultProvisionTtlSeconds,
  maxProvisionTtlSeconds,
  minProvisionTtlSeconds,
} from './provision-contracts.ts'
import { provisionStep } from './provision-machine.ts'
import { credentialOf, type ProvisionPolicy, provisionRule } from './provision-policy.ts'
import type { ProvisionStore } from './provision-store.ts'

/**
 * Provisioning behaviour: plan a credential's move to another enrolled machine, take the owner's one approval, and
 * record what happened so it can be seen and revoked. It never reads, seals, sends or prints a credential — the policy
 * decides what may travel, and the transport that will carry it is not part of this build, so `send` refuses `transport`
 * after every check it can make and nothing leaves the machine.
 */

/** A machine `devices.list` reports, decoded once at the boundary. */
export interface ProvisionDevice {
  readonly id: string
  readonly name: string
  readonly confirmedAt: number | null
  readonly expiresAt: number | null
  readonly revokedAt: number | null
}

const DeviceRow = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  confirmedAt: Schema.NullOr(Schema.Number),
  expiresAt: Schema.NullOr(Schema.Number),
  revokedAt: Schema.NullOr(Schema.Number),
})
const DeviceList = Schema.decodeUnknownOption(Schema.Struct({ devices: Schema.Array(DeviceRow) }))

const ResolvedError = Schema.decodeUnknownOption(Schema.Struct({ _tag: Schema.String, kind: Schema.optionalKey(Schema.String) }))

/** A kernel call by id answers errors as `unknown`; its tag is read here, never cast to a domain type. */
const isUnknownOperation = (error: unknown): boolean => {
  const decoded = ResolvedError(error)
  return Option.isSome(decoded) && decoded.value._tag === 'ResolutionError' && decoded.value.kind === 'UnknownOperation'
}

const Me = Schema.decodeUnknownOption(Schema.Struct({ installationOwner: Schema.Boolean }))

const failure = (reason: ProvisionFailure['reason'], message: string, hint: string) => new ProvisionFailure({ reason, message, hint })

const notEnrolled = (message: string, hint: string) => failure('not-enrolled', message, hint)

const unknownReceipt = (id: string) =>
  failure('unknown-receipt', `no provisioning receipt ${id}`, 'List the receipts with `mao accounts provision list` and use one of those ids.')

const transport = (message: string, hint: string) => failure('transport', message, hint)

const storage = (error: { readonly message: string; readonly hint: string }) => failure('storage', error.message, error.hint)

/**
 * Whether the plan's target is a machine this installation enrolled: a paired device that is confirmed, not revoked
 * and not expired. Anything else is `not-enrolled` with the one step that fixes it — never a fallback that sends anyway.
 */
export const enrollmentOf = (options: {
  readonly devices: ReadonlyArray<ProvisionDevice>
  readonly deviceId: string
  readonly now: number
}): { readonly enrolled: true; readonly label: string } | { readonly enrolled: false; readonly failure: ProvisionFailure } => {
  const device = options.devices.find(each => each.id === options.deviceId)
  if (device === undefined)
    return {
      enrolled: false,
      failure: notEnrolled(
        `no machine ${options.deviceId} is paired with this installation`,
        'Pair the machine first (`mao pair` on it), then check `mao devices list` and use the id it prints.',
      ),
    }
  if (device.revokedAt !== null)
    return {
      enrolled: false,
      failure: notEnrolled(`machine ${device.name} (${device.id}) was revoked`, 'Pair it again with a fresh link (`mao pair`), then plan again.'),
    }
  if (device.expiresAt !== null && device.expiresAt <= options.now)
    return {
      enrolled: false,
      failure: notEnrolled(`machine ${device.name} (${device.id}) expired`, 'Pair it again with a fresh link (`mao pair`), then plan again.'),
    }
  if (device.confirmedAt === null)
    return {
      enrolled: false,
      failure: notEnrolled(
        `machine ${device.name} (${device.id}) is waiting for its owner to compare the match code`,
        'Compare the code on both screens and confirm it (`mao devices confirm <id> --code XXXX-XXXX`), then plan again.',
      ),
    }
  return { enrolled: true, label: device.name }
}

export interface ProvisionDeps {
  readonly store: ProvisionStore
  readonly accounts: Store
  readonly policy: ProvisionPolicy
  readonly random: SecureRandom.SecureRandom['Service']
  readonly digest: Digest.Digest['Service']
  readonly now: Effect.Effect<number>
}

const base32 = '0123456789abcdefghjkmnpqrstvwxyz'

const encodeBase32 = (bytes: Uint8Array): string => [...bytes].map(byte => base32[byte & 31]).join('')

const utf8 = new TextEncoder()

/** The plan's canonical fields, in a fixed order: the digest the owner approves is of exactly what the plan carries. */
const canonicalPlan = (receipt: {
  readonly receipt: string
  readonly account: string
  readonly provider: string
  readonly credentialKind: string
  readonly transfer: string
  readonly target: { readonly kind: string; readonly deviceId: string }
  readonly destination: { readonly kind: string; readonly alias?: string }
  readonly expiresAt: number
}): string =>
  [
    receipt.receipt,
    receipt.account,
    receipt.provider,
    receipt.credentialKind,
    receipt.transfer,
    `${receipt.target.kind}:${receipt.target.deviceId}`,
    receipt.destination.kind === 'secret-store' ? `secret-store:${receipt.destination.alias ?? ''}` : 'cli-login',
    String(receipt.expiresAt),
  ].join('\n')

/** How each official CLI is named to a person in a refusal hint. */
const cliNames = new Map<string, string>([
  ['claude', 'Claude Code'],
  ['codex', 'Codex'],
  ['opencode', 'OpenCode'],
  ['copilot', 'Copilot'],
  ['vibe', 'Mistral Vibe'],
])

/** Provisioning behaviour over the receipt table, the accounts table and the pairing registry. */
export const makeProvision = (deps: ProvisionDeps) => {
  const byReceipt = (id: string) =>
    deps.store.get(id).pipe(
      Effect.mapError(storage),
      Effect.flatMap(found => (Option.isSome(found) ? Effect.succeed(found.value) : Effect.fail(unknownReceipt(id)))),
    )

  /** The enrolled machines of this installation, resolved through the pairing registry (`devices.list`). */
  const devices = Effect.gen(function* () {
    const kernel = yield* Kernel
    const listed = yield* kernel.invokeEncoded('devices.list', {}).pipe(
      Effect.map(devices => DeviceList(devices)),
      Effect.catch(error =>
        isUnknownOperation(error)
          ? Effect.fail(
              notEnrolled(
                'nothing is enrolled with this installation: no pairing registry answers, so no other machine can be provisioned',
                'Enable the pairing registry (`mao plugins enable relay`), pair the machine (`mao pair`), then check `mao devices list`.',
              ),
            )
          : Effect.die(error),
      ),
    )
    if (Option.isNone(listed))
      return yield* notEnrolled(
        'the pairing registry answered in a shape this build does not read, so no machine counts as enrolled',
        'Check that the relay plugin is up to date (`mao doctor`), then retry.',
      )
    return listed.value.devices
  })

  const enrolledTarget = (target: { readonly kind: 'device'; readonly deviceId: string }) =>
    Effect.gen(function* () {
      const now = yield* deps.now
      const found = enrollmentOf({ devices: yield* devices, deviceId: target.deviceId, now })
      if (!found.enrolled) return yield* found.failure
      return found.label
    })

  /** The installation owner: `members.me` when it answers, the local participant when no membership plugin is loaded. */
  const requireOwner = Effect.gen(function* () {
    const invocation = yield* CurrentInvocation
    if ((yield* CallerGrant) !== undefined && !(yield* CallerOwner))
      return yield* failure(
        'not-owner',
        'only the installation owner may approve or read provisionings',
        "Approve it from the owner's own session (`mao accounts provision approve <receipt> --digest <digest>`), or ask them to.",
      )
    const kernel = yield* Kernel
    const me = yield* kernel.invokeEncoded('members.me', {}).pipe(
      Effect.map(Me),
      Effect.catch(error =>
        isUnknownOperation(error)
          ? Effect.succeed(Option.none<{ readonly installationOwner: boolean }>())
          : Effect.fail(failure('storage', 'membership could not be checked', 'Check that the members plugin is up to date, then retry.')),
      ),
    )
    if (Option.isSome(me) && me.value.installationOwner) return
    if (Option.isNone(me) && invocation.participant.id === 'local' && invocation.participant.kind === 'human') return
    return yield* failure(
      'not-owner',
      'only the installation owner may approve or read provisionings',
      "Approve it from the owner's own session (`mao accounts provision approve <receipt> --digest <digest>`), or ask them to.",
    )
  })

  /** No agent ever approves, sends or revokes a credential, whatever its exposure. */
  const refuseAgent = (what: string) =>
    Effect.gen(function* () {
      const invocation = yield* CurrentInvocation
      if (invocation.participant.kind !== 'agent') return
      return yield* failure(
        'agent-refused',
        `an agent may not ${what}`,
        'Ask the person who owns this installation to run it themselves: a credential leaves a machine only through their decision.',
      )
    })

  const plan = (input: ProvisionPlanInput) =>
    Effect.gen(function* () {
      const stored = yield* deps.accounts.get(input.account).pipe(Effect.mapError(storage))
      if (Option.isNone(stored))
        return yield* failure('unknown-account', `no account ${input.account}`, 'List the accounts with `mao accounts list` and use one of those ids.')
      const account = stored.value.account
      if (account.host !== localHost)
        return yield* failure(
          'not-local',
          `account ${account.id} lives on ${account.host}, so its credential is not on this machine`,
          `Provision it from ${account.host}, or add a local account with \`mao accounts add\`.`,
        )
      const credential = credentialOf(account)
      const rule = provisionRule(deps.policy, credential.provider, credential.credentialKind)
      if (rule.decision === 'refuse')
        return yield* failure(
          'policy',
          `${credential.provider} ${credential.credentialKind} may not be sent to another machine: ${rule.note}`,
          credential.credentialKind === 'cli-oauth-login'
            ? `Plan it with transfer "relay" (\`accounts.provision.plan\`): ${cliNames.get(credential.provider) ?? credential.provider} signs in on the target itself, and none of its login is copied.`
            : 'Send it to that machine by hand, or add the account with a provider the policy knows (`anthropic`, `openai`, `deepseek`, `openrouter`, `opencode-go`, `mistral`).',
        )
      if (input.transfer !== rule.decision)
        return yield* failure(
          'policy',
          `${credential.provider} ${credential.credentialKind} may not travel by ${input.transfer}: ${rule.note}`,
          rule.decision === 'relay'
            ? `Plan it with transfer "relay" (\`accounts.provision.plan\`): ${cliNames.get(credential.provider) ?? credential.provider} signs in on the target itself, and none of its login is copied.`
            : 'Plan it with transfer "copy" (`accounts.provision.plan`): the key itself moves, into the target secret store.',
        )
      if (input.transfer === 'copy' && input.destination.kind !== 'secret-store')
        return yield* failure(
          'destination',
          'a copied key lands in the target secret store, not in a file this installation writes',
          'Name the secret store alias it lands under: `destination: { "kind": "secret-store", "alias": "MISTRAL_API_KEY" }`, then plan again.',
        )
      if (input.transfer === 'relay' && input.destination.kind !== 'cli-login')
        return yield* failure(
          'destination',
          'a relayed sign-in leaves no credential here to store, so it has no secret store alias to land under',
          'Plan it with `destination: { "kind": "cli-login" }`, then plan again.',
        )
      if (input.transfer === 'copy' && account.secret === null)
        return yield* failure(
          'no-secret',
          `account ${account.id} has no secret reference, so there is no key to copy`,
          `Add the key first (\`mao accounts add --kind api --provider ${credential.provider} --secret secret:ALIAS\`), then plan again.`,
        )
      const targetLabel = yield* enrolledTarget(input.target)
      const now = yield* deps.now
      const ttl = Math.min(Math.max(input.ttlSeconds ?? defaultProvisionTtlSeconds, minProvisionTtlSeconds), maxProvisionTtlSeconds)
      const receipt = `prv_${encodeBase32(yield* deps.random.randomBytes(16))}`
      const expiresAt = now + ttl * 1_000
      const digest = yield* deps.digest.digestHex(
        Digest.sha256,
        utf8.encode(
          canonicalPlan({
            receipt,
            account: account.id,
            provider: credential.provider,
            credentialKind: credential.credentialKind,
            transfer: input.transfer,
            target: input.target,
            destination: input.destination,
            expiresAt,
          }),
        ),
      )
      const record: ProvisionReceipt = {
        receipt,
        account: account.id,
        provider: credential.provider,
        credentialKind: credential.credentialKind,
        transfer: input.transfer,
        target: input.target,
        targetLabel,
        destination: input.destination,
        state: 'proposed',
        digest,
        note: rule.note,
        createdAt: now,
        expiresAt,
        approvedAt: null,
        approvedBy: null,
        sentAt: null,
        receivedAt: null,
        revokedAt: null,
        revokedReason: null,
      }
      yield* deps.store.insert(record).pipe(Effect.mapError(storage))
      return record
    })

  /** A receipt past its lifetime moves to `expired` once, then answers why nothing more happens. */
  const fresh = (receipt: ProvisionReceipt) =>
    Effect.gen(function* () {
      const now = yield* deps.now
      if (receipt.expiresAt > now || provisionStep(receipt.state, 'expire') === null) return receipt
      const expired: ProvisionReceipt = { ...receipt, state: 'expired' }
      yield* deps.store.save(expired).pipe(Effect.mapError(storage))
      return expired
    })

  const approve = (input: { readonly receipt: string; readonly digest: string }) =>
    Effect.gen(function* () {
      yield* refuseAgent('approve a provisioning')
      yield* requireOwner
      const invocation = yield* CurrentInvocation
      const receipt = yield* fresh(yield* byReceipt(input.receipt))
      if (receipt.state === 'expired')
        return yield* failure(
          'expired',
          `receipt ${receipt.receipt} expired before it was approved`,
          'Plan it again (`accounts.provision.plan`) and approve the new one.',
        )
      if (provisionStep(receipt.state, 'approve') === null)
        return yield* failure(
          'not-approved',
          `receipt ${receipt.receipt} is ${receipt.state}, so there is nothing left to approve`,
          receipt.state === 'received'
            ? 'It already arrived: read it with `accounts.provision.list`, and remove the credential on that machine if it should not be there.'
            : 'Plan it again (`accounts.provision.plan`) if the credential should still travel.',
        )
      if (receipt.digest !== input.digest)
        return yield* failure(
          'not-approved',
          `the approval names digest ${input.digest}, but receipt ${receipt.receipt} is ${receipt.digest}`,
          'Approve the digest `accounts.provision.plan` answered, or plan again and approve the new one.',
        )
      const approved: ProvisionReceipt = { ...receipt, state: 'approved', approvedAt: yield* deps.now, approvedBy: invocation.participant.id }
      yield* deps.store.save(approved).pipe(Effect.mapError(storage))
      return approved
    })

  const send = (input: { readonly receipt: string }) =>
    Effect.gen(function* () {
      yield* refuseAgent('send a credential to another machine')
      yield* requireOwner
      const receipt = yield* fresh(yield* byReceipt(input.receipt))
      if (receipt.state === 'expired')
        return yield* failure(
          'expired',
          `receipt ${receipt.receipt} expired before it was sent`,
          'Plan it again (`accounts.provision.plan`) and approve the new one.',
        )
      if (provisionStep(receipt.state, 'send') === null)
        return yield* failure(
          'not-approved',
          `receipt ${receipt.receipt} is ${receipt.state}, not approved, so nothing may be sent`,
          'Approve it first (`accounts.provision.approve`), after reading the plan it answers.',
        )
      // The policy and the enrollment are read again: a row that changed, or a machine revoked since the plan, refuses here.
      const rule = provisionRule(deps.policy, receipt.provider, receipt.credentialKind)
      if (rule.decision !== receipt.transfer)
        return yield* failure(
          'policy',
          `the credential policy no longer allows a ${receipt.transfer} of ${receipt.provider} ${receipt.credentialKind}: ${rule.note}`,
          'Revoke this plan (`accounts.provision.revoke`) and plan it again to see what the policy allows now.',
        )
      yield* enrolledTarget(receipt.target)
      return yield* transport(
        `nothing left this machine: receipt ${receipt.receipt} is approved, and this build has no provisioning transport`,
        `The approval stands until it expires; \`accounts.provision.revoke\` withdraws it. Delivery, sealed to the target, ships with the transport.`,
      )
    })

  const receive = (input: { readonly receipt: string }) =>
    Effect.gen(function* () {
      yield* refuseAgent('receive a credential')
      const receipt = yield* byReceipt(input.receipt)
      if (provisionStep(receipt.state, 'receive') === null)
        return yield* failure(
          'not-approved',
          `receipt ${receipt.receipt} is ${receipt.state}, so no delivery is waiting to be received`,
          'Send it first (`accounts.provision.send`) on the machine that holds the credential.',
        )
      return yield* transport(
        `the delivery of receipt ${receipt.receipt} has not arrived on this machine`,
        'Nothing was written. Delivery needs the provisioning transport, which this build does not load; ask the owner to revoke the receipt if it should not travel.',
      )
    })

  const revoke = (input: { readonly receipt: string; readonly reason?: string | undefined }) =>
    Effect.gen(function* () {
      yield* refuseAgent('revoke a provisioning')
      yield* requireOwner
      const receipt = yield* byReceipt(input.receipt)
      if (receipt.state === 'received')
        return yield* failure(
          'already-delivered',
          `receipt ${receipt.receipt} already arrived, so it cannot be recalled from here`,
          receipt.destination.kind === 'secret-store'
            ? `Remove the credential on that machine (\`mao secrets remove ${receipt.destination.alias}\` there).`
            : "Sign that machine's CLI out there; nothing of its login was ever sent.",
        )
      if (provisionStep(receipt.state, 'revoke') === null) return receipt
      const revoked: ProvisionReceipt = { ...receipt, state: 'revoked', revokedAt: yield* deps.now, revokedReason: input.reason ?? null }
      yield* deps.store.save(revoked).pipe(Effect.mapError(storage))
      return revoked
    })

  const list = (input: { readonly state?: ProvisionState | undefined; readonly limit?: number | undefined }) =>
    Effect.gen(function* () {
      yield* requireOwner
      const receipts = yield* deps.store.list({ state: input.state, limit: input.limit ?? 50 }).pipe(Effect.mapError(storage))
      return { receipts }
    })

  return { plan, approve, send, receive, revoke, list }
}
