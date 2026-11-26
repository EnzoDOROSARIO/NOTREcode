import { describeCarrierPath } from '@maocode/relay/carrier'
import { type Device, devicesConfirm, devicesList, devicesRevoke, devicesSelf, relayStatus } from '@maocode/relay/contracts'
import { PairOptions } from '@maocode/relay/pair-options'
import { type PairingGrant, pairingOffer } from '@maocode/pairing/contracts'
import type { RuntimeShape } from '@maocode/runtime'
import { Clock, Effect } from 'effect'
import { type Caller, callerOf, withCaller } from '../caller.ts'
import { confirm } from '../confirm.ts'
import { cliErrors, type CliFailure } from '../errors.ts'
import { Output, render } from '../output.ts'
import type { RemoteTarget } from '../remote-flags.ts'
import { type CliEnvironment, type CliRequirements, withCoreRuntime } from '../runtime.ts'

/** The relay plugin is the only thing serving these operations: a one-shot command needs no CLI capability loaded. */
const core = { capabilities: [] } as const

const requireRelay = (runtime: RuntimeShape) =>
  runtime.config.plugins.builtin.relay?.enabled === true
    ? Effect.void
    : Effect.fail(
        cliErrors.failure(
          'the relay is not enabled in this installation',
          'Run `mao plugins enable relay`, set relay.url (wss://…) and relay.appUrl (https://…), then `mao serve` to hold the connection.',
        ),
      )

/** A grant the flags fill in one field at a time: the contract's shape, with its optional keys writable. */
type WritableGrant = { -readonly [Key in keyof PairingGrant]: PairingGrant[Key] }

/**
 * One relay call, local or on the server. Locally the relay plugin must be on, and a disabled plugin explains how to
 * enable it instead of answering "unknown operation"; over `--remote-url` the server's own config decides, so a laptop
 * with the relay off can still list, revoke or pair a device on the installation that holds the connection.
 */
const withRelay = <A>(
  target: RemoteTarget,
  use: (caller: Caller) => Effect.Effect<A, CliFailure, CliEnvironment>,
): Effect.Effect<A, CliFailure, CliRequirements> =>
  target._tag === 'Remote'
    ? withCaller(target, core, use)
    : withCoreRuntime(({ kernel, runtime }) => requireRelay(runtime).pipe(Effect.andThen(use(callerOf(kernel)))))

const since = (at: number | null) => (at === null ? 'never' : new Date(at).toISOString().replace(/\.\d+Z$/, 'Z'))

const deviceLine = (device: Device) =>
  `${device.id}\t${device.name}\t${device.expose.join(',')}\tseen ${since(device.lastSeenAt)}\t${device.expiresAt === null ? 'no expiry' : `expires ${since(device.expiresAt)}`}\t${device.approve ? 'may approve runs' : 'no approvals'}\t${device.confirmedAt === null ? `awaiting confirmation: mao devices confirm ${device.id} --code ${device.sas ?? 'XXXX-XXXX'}` : 'confirmed'}${device.revokedAt === null ? '' : `\trevoked ${since(device.revokedAt)}`}`

/** `mao devices confirm`: the owner compares the code both screens showed and admits the device. */
const confirmDevice = (options: { readonly id: string; readonly code: string; readonly target: RemoteTarget }) =>
  withRelay(options.target, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const device = yield* caller.invoke(devicesConfirm, { id: options.id, code: options.code }).pipe(Effect.mapError(cliErrors.renderError))
      yield* render(device, out.line(deviceLine(device)))
    }),
  )

/** `mao pair`: the `link` pairing method's offer, printed as its QR code and the link a phone opens. */
const pair = (options: {
  /** Operation ids and groups; `--scope` replaces it, and neither keeps the historical `@default`. */
  readonly expose?: ReadonlyArray<string> | undefined
  readonly ttlSeconds: number
  /** Comma-separated scope presets or exposure entries; replaces `--expose`. */
  readonly scope?: string | undefined
  /** Device lifetime: `2h`, `7d`, `90` (seconds); absent means it never expires. */
  readonly expires?: string | undefined
  /** Owner-granted approval capability. */
  readonly approve: boolean
  /** Hold the device until the owner confirms the match code both screens show. */
  readonly confirm: boolean
  readonly target: RemoteTarget
}) =>
  withRelay(options.target, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      if (options.expose !== undefined && options.scope !== undefined)
        return yield* cliErrors.failure(
          '--scope and --expose name the same grant',
          'Pass one of them: --scope ui for a preset, or --expose @default,tools.list for operation ids.',
        )
      const deviceTtl = PairOptions.deviceTtl(options.expires)
      if ('problem' in deviceTtl)
        return yield* cliErrors.failure(deviceTtl.problem, 'Pass --expires 2h (or 30m, 7d, 3600); leave it out for a device that never expires.')
      const expose = options.scope === undefined ? (options.expose ?? ['@default']) : PairOptions.exposeOf(options.scope)
      // Each flag adds its grant field only when it was given: an omitted lifetime is not the same as a default one.
      const grant: WritableGrant = { expose }
      if (deviceTtl.seconds !== undefined) grant.deviceTtlSeconds = deviceTtl.seconds
      if (options.approve) grant.approve = true
      if (options.confirm) grant.confirm = true
      const offer = yield* caller.invoke(pairingOffer, { method: 'link', grant, ttlSeconds: options.ttlSeconds }).pipe(Effect.mapError(cliErrors.renderError))
      const presented = (kind: 'link' | 'qr') => offer.present.find(each => each.kind === kind)?.value ?? ''
      // The offer says where and until when, not the device's lifetime: this command named it, so it prints it back.
      const deviceExpiresAt = deviceTtl.seconds === undefined ? null : (yield* Clock.currentTimeMillis) + deviceTtl.seconds * 1_000
      yield* render(
        offer,
        Effect.gen(function* () {
          yield* out.line(presented('qr'))
          yield* out.line(presented('link'))
          yield* out.status(
            `Scan with the phone, or open the link on it. Single use, expires ${since(offer.expiresAt)}; grants ${expose.join(', ')}. The device ${deviceExpiresAt === null ? 'never expires (mao devices revoke ends it)' : `expires ${since(deviceExpiresAt)}`}. ${options.approve ? 'It may approve runs.' : 'Approvals stay with you (pair with --approve to grant them).'}${options.confirm ? ' It waits for you to compare the 8-character code both screens show and run `mao devices confirm`.' : ''} Keep \`mao serve\` running so the phone can reach this installation.`,
          )
        }),
      )
    }),
  )

const list = (options: { readonly all: boolean; readonly target: RemoteTarget }) =>
  withRelay(options.target, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const result = yield* caller.invoke(devicesList, { includeRevoked: options.all }).pipe(Effect.mapError(cliErrors.renderError))
      yield* render(
        result,
        Effect.gen(function* () {
          if (result.devices.length === 0) return yield* out.status('No paired devices. Pair a phone with `mao pair`.')
          for (const device of result.devices) yield* out.line(deviceLine(device))
        }),
      )
    }),
  )

const revoke = (options: { readonly id: string; readonly yes: boolean; readonly target: RemoteTarget }) =>
  withRelay(options.target, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const accepted = yield* confirm({
        yes: options.yes,
        question: `Revoke ${options.id}? Its open sessions close and it must pair again.`,
        unattended: { message: `${options.id} is still paired: nobody can be asked`, hint: 'Re-run with --yes to revoke it.' },
      })
      if (!accepted) return yield* cliErrors.failure(`${options.id} stays paired`, 'Run `mao devices revoke <id>` again when you want to cut it off.')
      const device = yield* caller.invoke(devicesRevoke, { id: options.id, confirm: true } as const).pipe(Effect.mapError(cliErrors.renderError))
      yield* render(device, out.line(deviceLine(device)))
    }),
  )

/** The device this command runs as: only a caller connected through the relay is one; `--revoke` cuts it off. */
const self = (options: { readonly revoke: boolean; readonly yes: boolean; readonly target: RemoteTarget }) =>
  withRelay(options.target, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      if (options.revoke) {
        const accepted = yield* confirm({
          yes: options.yes,
          question: 'Revoke this device? It must pair again to reach the installation.',
          unattended: { message: 'this device is still paired: nobody can be asked', hint: 'Re-run with --yes to revoke it.' },
        })
        if (!accepted) return yield* cliErrors.failure('this device stays paired', 'Run `mao devices self --revoke` again when you want to cut it off.')
      }
      const device = yield* caller.invoke(devicesSelf, options.revoke ? { revoke: true } : {}).pipe(Effect.mapError(cliErrors.renderError))
      yield* render(device, out.line(deviceLine(device)))
    }),
  )

const status = (options: { readonly target: RemoteTarget }) =>
  withRelay(options.target, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const result = yield* caller.invoke(relayStatus, {}).pipe(Effect.mapError(cliErrors.renderError))
      yield* render(
        result,
        Effect.gen(function* () {
          yield* out.line(`relay        ${result.relay ?? '(relay.url not set)'}`)
          yield* out.line(`rendezvous   ${result.rendezvous}`)
          yield* out.line(`installation ${result.installation}`)
          if (result.peerUrl !== null) yield* out.line(`peer url     ${result.peerUrl}`)
          yield* out.line(`devices      ${result.devices} paired, ${result.pendingPairings} pairing link(s) open`)
          yield* out.line(`connection   ${result.connection ?? 'held by `mao serve`, not this command'}`)
          for (const reach of result.direct)
            yield* out.line(`direct       ${reach.kind} ${reach.addresses.join(', ')}${reach.relayUrl === undefined ? '' : ` (relay ${reach.relayUrl})`}`)
          for (const each of result.devicePaths) yield* out.line(`path         ${each.deviceId} ${describeCarrierPath(each.path)}`)
        }),
      )
    }),
  )

/** The relay commands, grouped so the module has one export. */
export const relay = { pair, list, confirmDevice, revoke, self, status }
