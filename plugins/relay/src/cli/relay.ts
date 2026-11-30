import {
  type CallerShape,
  Caller,
  type CliFailure,
  type CommandServices,
  Confirm,
  type ConfirmOptions,
  defineCliCommand,
  failure,
  Output,
  render,
} from '@maocode/cli-plugin'
import { type PairingGrant, pairingOffer } from '@maocode/pairing/contracts'
import { Clock, Effect, Schema } from 'effect'
import { describeCarrierPath } from '../carrier.ts'
import { type Device, devicesConfirm, devicesList, devicesRevoke, devicesSelf, relayStatus } from '../contracts.ts'
import { PairOptions } from '../pair-options.ts'

/** A disabled plugin explains how to enable it instead of answering "unknown operation". */
const requireRelay = (caller: CallerShape) =>
  caller.invoke(relayStatus, {}).pipe(
    Effect.asVoid,
    Effect.catchIf(
      error => error.code === 'not_found',
      () =>
        failure(
          'the relay is not enabled in this installation',
          'Run `mao web login` for a one-use link to this installation in a browser on this machine. To pair another device over the internet, run `mao plugins enable relay`, then `mao config set relay.url wss://…` and `mao config set relay.appUrl https://…` to point it at a relay and at the page a phone opens, and `mao serve` to hold the connection.',
        ),
    ),
  )

/**
 * One relay call, local or on the server. Locally the relay plugin must be on; over `--remote-url` the server's own config
 * decides, so a laptop with the relay off can still list, revoke or pair a device on the installation that holds the
 * connection.
 */
const withRelay = <A>(use: (caller: CallerShape) => Effect.Effect<A, CliFailure, CommandServices>): Effect.Effect<A, CliFailure, CommandServices> =>
  Effect.gen(function* () {
    const caller = yield* Caller
    if (!caller.remote) yield* requireRelay(caller)
    return yield* use(caller)
  })

const ask = (options: ConfirmOptions) => Effect.flatMap(Confirm, confirm => confirm(options))

const since = (at: number | null) => (at === null ? 'never' : new Date(at).toISOString().replace(/\.\d+Z$/, 'Z'))

const deviceLine = (device: Device) =>
  `${device.id}\t${device.name}\t${device.expose.join(',')}\tseen ${since(device.lastSeenAt)}\t${device.expiresAt === null ? 'no expiry' : `expires ${since(device.expiresAt)}`}\t${device.approve ? 'may approve runs' : 'no approvals'}\t${device.confirmedAt === null ? `awaiting confirmation: mao devices confirm ${device.id} --code ${device.sas ?? 'XXXX-XXXX'}` : 'confirmed'}${device.revokedAt === null ? '' : `\trevoked ${since(device.revokedAt)}`}`

/** A grant the flags fill in one field at a time: the contract's shape, with its optional keys writable. */
type WritableGrant = { -readonly [Key in keyof PairingGrant]: PairingGrant[Key] }

const noFields = Schema.Struct({})
const toggle = (description: string) => Schema.optionalKey(Schema.Boolean.annotate({ description }))
/** Comma lists are what the flags have always taken: `--expose @default,tools.list` is two entries. */
const commaList = (text: string) =>
  text
    .split(',')
    .map(each => each.trim())
    .filter(each => each !== '')

const deviceId = Schema.String.annotate({ description: 'Device id from `mao devices list`.' })

/** The `link` pairing method's offer, printed as its QR code and the link a phone opens. */
const pairDevice = (options: {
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
}) =>
  withRelay(caller =>
    Effect.gen(function* () {
      const out = yield* Output
      if (options.expose !== undefined && options.scope !== undefined)
        return yield* failure(
          '--scope and --expose name the same grant',
          'Pass one of them: --scope ui for a preset, or --expose @default,tools.list for operation ids.',
        )
      const deviceTtl = PairOptions.deviceTtl(options.expires)
      if ('problem' in deviceTtl)
        return yield* failure(deviceTtl.problem, 'Pass --expires 2h (or 30m, 7d, 3600); leave it out for a device that never expires.')
      const expose = options.scope === undefined ? (options.expose ?? ['@default']) : PairOptions.exposeOf(options.scope)
      // Each flag adds its grant field only when it was given: an omitted lifetime is not the same as a default one.
      const grant: WritableGrant = { expose }
      if (deviceTtl.seconds !== undefined) grant.deviceTtlSeconds = deviceTtl.seconds
      if (options.approve) grant.approve = true
      if (options.confirm) grant.confirm = true
      const offer = yield* caller.invoke(pairingOffer, { method: 'link', grant, ttlSeconds: options.ttlSeconds })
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

const list = (options: { readonly all: boolean }) =>
  withRelay(caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const result = yield* caller.invoke(devicesList, { includeRevoked: options.all })
      yield* render(
        result,
        Effect.gen(function* () {
          if (result.devices.length === 0) return yield* out.status('No paired devices. Pair a phone with `mao pair`.')
          for (const device of result.devices) yield* out.line(deviceLine(device))
        }),
      )
    }),
  )

/** `mao devices confirm`: the owner compares the code both screens showed and admits the device. */
const confirmDevice = (options: { readonly id: string; readonly code: string }) =>
  withRelay(caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const device = yield* caller.invoke(devicesConfirm, { id: options.id, code: options.code })
      yield* render(device, out.line(deviceLine(device)))
    }),
  )

const revoke = (options: { readonly id: string; readonly yes: boolean }) =>
  withRelay(caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const accepted = yield* ask({
        yes: options.yes,
        question: `Revoke ${options.id}? Its open sessions close and it must pair again.`,
        unattended: { message: `${options.id} is still paired: nobody can be asked`, hint: 'Re-run with --yes to revoke it.' },
      })
      if (!accepted) return yield* failure(`${options.id} stays paired`, 'Run `mao devices revoke <id>` again when you want to cut it off.')
      const device = yield* caller.invoke(devicesRevoke, { id: options.id, confirm: true } as const)
      yield* render(device, out.line(deviceLine(device)))
    }),
  )

/** The device this command runs as: only a caller connected through the relay is one; `--revoke` cuts it off. */
const self = (options: { readonly revoke: boolean; readonly yes: boolean }) =>
  withRelay(caller =>
    Effect.gen(function* () {
      const out = yield* Output
      if (options.revoke) {
        const accepted = yield* ask({
          yes: options.yes,
          question: 'Revoke this device? It must pair again to reach the installation.',
          unattended: { message: 'this device is still paired: nobody can be asked', hint: 'Re-run with --yes to revoke it.' },
        })
        if (!accepted) return yield* failure('this device stays paired', 'Run `mao devices self --revoke` again when you want to cut it off.')
      }
      const device = yield* caller.invoke(devicesSelf, options.revoke ? { revoke: true } : {})
      yield* render(device, out.line(deviceLine(device)))
    }),
  )

const status = () =>
  withRelay(caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const result = yield* caller.invoke(relayStatus, {})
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

export const pair = defineCliCommand({
  args: noFields,
  flags: Schema.Struct({
    scope: Schema.optionalKey(
      Schema.String.annotate({
        description:
          'Device grant as presets: view (reads), drive (@default), ui (+ agents), admin; or comma-separated operation ids (shell.run, fs.read). Default @default.',
      }),
    ),
    expose: Schema.optionalKey(
      Schema.String.annotate({
        description: 'Comma-separated exposure for the device: @default, @admin, or operation ids. @admin only when listed. Replaced by --scope.',
      }),
    ),
    expires: Schema.optionalKey(
      Schema.String.annotate({
        description: 'How long the paired device keeps access (60s–365d): 30m, 2h, 7d, 1d12h, or seconds. Omitted: no expiry until `mao devices revoke`.',
      }),
    ),
    approve: toggle(
      'Owner-granted: let this device approve and reject runs. Without it a device can start runs but a person on this installation answers their parked approvals.',
    ),
    confirm: toggle('Hold the device until you compare the 8-character code both screens show and run `mao devices confirm <id> --code XXXX-XXXX`.'),
    ttl: Schema.optionalKey(Schema.Int.annotate({ description: 'Seconds the single-use pairing link stays valid (30–86400). Default 600.' })),
  }),
  run: ({ flags }) =>
    pairDevice({
      expose: flags.expose === undefined ? undefined : commaList(flags.expose),
      ttlSeconds: flags.ttl ?? 600,
      scope: flags.scope,
      expires: flags.expires,
      approve: flags.approve === true,
      confirm: flags.confirm === true,
    }),
})

export const listDevices = defineCliCommand({
  args: noFields,
  flags: Schema.Struct({ all: toggle('Include revoked devices.') }),
  run: ({ flags }) => list({ all: flags.all === true }),
})

export const revokeDevice = defineCliCommand({
  args: Schema.Struct({ id: deviceId }),
  flags: Schema.Struct({ yes: toggle('Revoke without asking (scripts).') }),
  run: ({ args, flags }) => revoke({ id: args.id, yes: flags.yes === true }),
})

export const confirmDeviceCommand = defineCliCommand({
  args: Schema.Struct({ id: deviceId }),
  flags: Schema.Struct({
    code: Schema.String.annotate({ description: 'The 8-character match code both screens showed (`XXXX-XXXX`); its dash, spaces and case do not matter.' }),
  }),
  run: ({ args, flags }) => confirmDevice({ id: args.id, code: flags.code }),
})

export const selfDevice = defineCliCommand({
  args: noFields,
  flags: Schema.Struct({
    revoke: toggle('Revoke the device this command runs as.'),
    yes: toggle('Revoke without asking (scripts).'),
  }),
  run: ({ flags }) => self({ revoke: flags.revoke === true, yes: flags.yes === true }),
})

export const relayStatusCommand = defineCliCommand({ args: noFields, flags: noFields, run: () => status() })
