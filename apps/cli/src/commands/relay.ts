import { type Device, devicesConfirm, devicesList, devicesPair, devicesRevoke, devicesSelf, relayStatus } from '@maocode/relay/contracts'
import { PairOptions } from '@maocode/relay/pair-options'
import type { RuntimeShape } from '@maocode/runtime'
import { Effect, Option } from 'effect'
import { confirm } from '../confirm.ts'
import { cliErrors } from '../errors.ts'
import { Output, render } from '../output.ts'
import { withCoreRuntime } from '../runtime.ts'

const requireRelay = (runtime: RuntimeShape) =>
  runtime.config.plugins.builtin.relay?.enabled === true
    ? Effect.void
    : Effect.fail(
        cliErrors.failure(
          'the relay is not enabled in this installation',
          'Run `mao plugins enable relay`, set relay.url (wss://…) and relay.appUrl (https://…), then `mao serve` to hold the connection.',
        ),
      )

const since = (at: number | null) => (at === null ? 'never' : new Date(at).toISOString().replace(/\.\d+Z$/, 'Z'))

const deviceLine = (device: Device) =>
  `${device.id}\t${device.name}\t${device.expose.join(',')}\tseen ${since(device.lastSeenAt)}\t${device.expiresAt === null ? 'no expiry' : `expires ${since(device.expiresAt)}`}\t${device.approve ? 'may approve runs' : 'no approvals'}\t${device.confirmedAt === null ? `awaiting confirmation: mao devices confirm ${device.id} --code ${device.sas ?? 'XXXX-XXXX'}` : 'confirmed'}${device.revokedAt === null ? '' : `\trevoked ${since(device.revokedAt)}`}`

/** `mao devices confirm`: the owner compares the code both screens showed and admits the device. */
const confirmDevice = (options: { readonly id: string; readonly code: string }) =>
  withCoreRuntime(({ kernel, runtime }) =>
    Effect.gen(function* () {
      yield* requireRelay(runtime)
      const out = yield* Output
      const device = yield* kernel.invoke(devicesConfirm, { id: options.id, code: options.code }).pipe(Effect.mapError(cliErrors.renderError))
      yield* render(device, out.line(deviceLine(device)))
    }),
  )

/** `mao pair`: a one-time pairing link as a terminal QR code; the phone scans it and pairs through the relay. */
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
}) =>
  withCoreRuntime(({ kernel, runtime }) =>
    Effect.gen(function* () {
      yield* requireRelay(runtime)
      const out = yield* Output
      if (options.expose !== undefined && options.scope !== undefined)
        return yield* cliErrors.failure(
          '--scope and --expose name the same grant',
          'Pass one of them: --scope ui for a preset, or --expose @default,tools.list for operation ids.',
        )
      const deviceTtl = PairOptions.parseExpires(options.expires)
      const ttlProblem = PairOptions.ttlProblem(deviceTtl)
      if (Option.isSome(ttlProblem))
        return yield* cliErrors.failure(ttlProblem.value, 'Pass --expires 2h (or 30m, 7d, 3600); leave it out for a device that never expires.')
      const expose = options.scope === undefined ? (options.expose ?? ['@default']) : PairOptions.exposeOf(options.scope)
      const deviceLifetime = deviceTtl === undefined || deviceTtl === 'invalid' ? {} : { deviceTtlSeconds: deviceTtl }
      const approval = options.approve ? { approve: true } : {}
      const confirmation = options.confirm ? { confirm: true } : {}
      const pairing = yield* kernel
        .invoke(devicesPair, { expose, ttlSeconds: options.ttlSeconds, ...deviceLifetime, ...approval, ...confirmation })
        .pipe(Effect.mapError(cliErrors.renderError))
      yield* render(
        pairing,
        Effect.gen(function* () {
          yield* out.line(pairing.qr)
          yield* out.line(pairing.link)
          yield* out.status(
            `Scan with the phone, or open the link on it. Single use, expires ${since(pairing.expiresAt)}; grants ${pairing.expose.join(', ')}. The device ${pairing.deviceExpiresAt === null ? 'never expires (mao devices revoke ends it)' : `expires ${since(pairing.deviceExpiresAt)}`}. ${pairing.approve ? 'It may approve runs.' : 'Approvals stay with you (pair with --approve to grant them).'}${pairing.confirm ? ' It waits for you to compare the 8-character code both screens show and run `mao devices confirm`.' : ''} Keep \`mao serve\` running so the phone can reach this installation.`,
          )
        }),
      )
    }),
  )

const list = (options: { readonly all: boolean }) =>
  withCoreRuntime(({ kernel, runtime }) =>
    Effect.gen(function* () {
      yield* requireRelay(runtime)
      const out = yield* Output
      const result = yield* kernel.invoke(devicesList, { includeRevoked: options.all }).pipe(Effect.mapError(cliErrors.renderError))
      yield* render(
        result,
        Effect.gen(function* () {
          if (result.devices.length === 0) return yield* out.status('No paired devices. Pair a phone with `mao pair`.')
          for (const device of result.devices) yield* out.line(deviceLine(device))
        }),
      )
    }),
  )

const revoke = (options: { readonly id: string; readonly yes: boolean }) =>
  withCoreRuntime(({ kernel, runtime }) =>
    Effect.gen(function* () {
      yield* requireRelay(runtime)
      const out = yield* Output
      const accepted = yield* confirm({
        yes: options.yes,
        question: `Revoke ${options.id}? Its open sessions close and it must pair again.`,
        unattended: { message: `${options.id} is still paired: nobody can be asked`, hint: 'Re-run with --yes to revoke it.' },
      })
      if (!accepted) return yield* cliErrors.failure(`${options.id} stays paired`, 'Run `mao devices revoke <id>` again when you want to cut it off.')
      const device = yield* kernel.invoke(devicesRevoke, { id: options.id, confirm: true }).pipe(Effect.mapError(cliErrors.renderError))
      yield* render(device, out.line(deviceLine(device)))
    }),
  )

/** The device this command runs as: only a caller connected through the relay is one; `--revoke` cuts it off. */
const self = (options: { readonly revoke: boolean; readonly yes: boolean }) =>
  withCoreRuntime(({ kernel, runtime }) =>
    Effect.gen(function* () {
      yield* requireRelay(runtime)
      const out = yield* Output
      if (options.revoke) {
        const accepted = yield* confirm({
          yes: options.yes,
          question: 'Revoke this device? It must pair again to reach the installation.',
          unattended: { message: 'this device is still paired: nobody can be asked', hint: 'Re-run with --yes to revoke it.' },
        })
        if (!accepted) return yield* cliErrors.failure('this device stays paired', 'Run `mao devices self --revoke` again when you want to cut it off.')
      }
      const device = yield* kernel.invoke(devicesSelf, options.revoke ? { revoke: true } : {}).pipe(Effect.mapError(cliErrors.renderError))
      yield* render(device, out.line(deviceLine(device)))
    }),
  )

const status = () =>
  withCoreRuntime(({ kernel, runtime }) =>
    Effect.gen(function* () {
      yield* requireRelay(runtime)
      const out = yield* Output
      const result = yield* kernel.invoke(relayStatus, {}).pipe(Effect.mapError(cliErrors.renderError))
      yield* render(
        result,
        Effect.gen(function* () {
          yield* out.line(`relay        ${result.relay ?? '(relay.url not set)'}`)
          yield* out.line(`rendezvous   ${result.rendezvous}`)
          yield* out.line(`installation ${result.installation}`)
          if (result.peerUrl !== null) yield* out.line(`peer url     ${result.peerUrl}`)
          yield* out.line(`devices      ${result.devices} paired, ${result.pendingPairings} pairing link(s) open`)
          yield* out.line(`connection   ${result.connection ?? 'held by `mao serve`, not this command'}`)
        }),
      )
    }),
  )

/** The relay commands, grouped so the module has one export. */
export const relay = { pair, list, confirmDevice, revoke, self, status }
