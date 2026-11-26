import {
  type AssistDevice,
  type AssistEvent,
  assistPlugin,
  type AssistPrompt,
  AssistScopes,
  type AssistScope,
  type AssistSessionShape,
  liveLog,
  makeAssistSession,
} from '@maocode/assist'
import type { KernelShape } from '@maocode/kernel'
import { pairingDecide, pairingOffer, pairingRequests } from '@maocode/pairing/contracts'
import { describeCarrierPath } from '@maocode/relay/carrier'
import { RelayOptions } from '@maocode/relay/config'
import { type Device, devicesConfirm, devicesList, devicesPair, devicesRevoke, relayServe, relayStatus } from '@maocode/relay/contracts'
import { Clock, Deferred, Duration, Effect, Option, Path, Ref, Schedule, Schema, Stdio, Stream, Terminal } from 'effect'
import { cliErrors } from '../errors.ts'
import { Output } from '../output.ts'
import { projectPath } from '../project.ts'
import { withCliRuntime } from '../runtime.ts'

export interface GetHelpOptions {
  readonly scope: AssistScope
  /** How long the helper's device stays admitted. */
  readonly minutes: number
  /** Answer `a` up front: changes run without asking for the whole session. */
  readonly trustSession: boolean
  /** The consent screen was answered on the command line (`mao get-help --yes` in a script). */
  readonly yes: boolean
  /** `link` prints a one-time pairing link; `code` prints a reusable code the helper `mao join`s and reads out. */
  readonly method: 'link' | 'code'
}

/** How long the pairing offer stays acceptable: one session's worth, from the consent screen to the helper joining. */
const pairingLinkTtlSeconds = 600

/** How often the `code` method looks for a helper asking at its door. */
const requestPoll = Duration.millis(250)

const relaySettings = (runtime: {
  readonly config: {
    readonly plugins: { readonly builtin: Readonly<Record<string, { readonly enabled?: boolean | undefined; readonly config?: unknown } | undefined>> }
  }
}) => Schema.decodeUnknownOption(RelayOptions)(runtime.config.plugins.builtin.relay?.config ?? {})

const requireRelay = (runtime: Parameters<typeof relaySettings>[0]) =>
  Effect.gen(function* () {
    if (runtime.config.plugins.builtin.relay?.enabled !== true)
      return yield* cliErrors.failure(
        'the relay is not enabled in this installation',
        'A help session pairs the helper through this installation’s own relay. Run `mao plugins enable relay`, set relay.url and relay.appUrl, then retry.',
      )
    const settings = relaySettings(runtime)
    const url = Option.getOrUndefined(Option.flatMap(settings, values => Option.fromUndefinedOr(values.url)))
    const appUrl = Option.getOrUndefined(Option.flatMap(settings, values => Option.fromUndefinedOr(values.appUrl)))
    if (url === undefined || appUrl === undefined)
      return yield* cliErrors.failure(
        'relay.url and relay.appUrl are not set',
        'Set them with `mao config set relay.url wss://…` and `mao config set relay.appUrl https://…`, or deploy the relay (deploy/README.md).',
      )
    return { url, appUrl }
  })

/**
 * Reads one line from the terminal. `None` is a closed terminal (Ctrl-D, a stdin that went away), which is not an empty
 * answer: a caller that read it as `''` would admit on EOF or spin forever, so every caller must stop on it.
 */
const readLine = Effect.gen(function* () {
  const terminal = yield* Terminal.Terminal
  return yield* terminal.readLine.pipe(
    Effect.map(line => Option.some(line.trim().toLowerCase())),
    Effect.catchTag('QuitError', () => Effect.succeed(Option.none())),
  )
})

const consentLines = (options: GetHelpOptions, auditPath: string) => [
  'Help session on this machine',
  `  scope       ${options.scope}: ${AssistScopes.describe(options.scope)}`,
  '  approvals   reads run without asking and are logged; every change waits for your y / a / n (120 s, then refused)',
  `  lifetime    ${options.minutes} minute(s), then the helper’s device expires by itself`,
  `  joining     ${options.method === 'link' ? 'a one-time pairing link it opens' : 'a pairing code it pastes into `mao join`, then the code its screen shows'}`,
  `  audit       ${auditPath} (one JSONL line per call; the same lines print here)`,
  '  stop        q then Enter, or Ctrl-C: the helper’s device is revoked and the session ends',
]

/** The host's consent, asked before anything dials: the whole point is that no link exists until the person agrees. */
const consent = (options: GetHelpOptions, auditPath: string) =>
  Effect.gen(function* () {
    const out = yield* Output
    yield* out.status(consentLines(options, auditPath).join('\n'))
    if (options.yes) return 'allowed' as const
    const stdio = yield* Stdio.Stdio
    // A piped `mao get-help` must never read EOF as "yes": it says which flag starts the session unattended.
    if (!(yield* stdio.stdinIsTerminal)) return 'unattended' as const
    yield* out.status('Allow a helper to join this session? [Y/n]')
    // The prompt's default answers a closed terminal too; nothing is admitted before the match code is compared below.
    return Option.match(yield* readLine, {
      onNone: () => 'allowed' as const,
      onSome: answer => (answer === '' || answer === 'y' || answer === 'yes' ? ('allowed' as const) : ('refused' as const)),
    })
  })

const promptLine = (prompt: AssistPrompt) =>
  `? ${prompt.operation}${prompt.summary === '' ? '' : ` (${prompt.summary})`} — [y]es / [a]lways this session / [n]o`

const answerOf = (text: string) => (text === 'y' || text === 'yes' ? 'yes' : text === 'a' || text === 'always' ? 'always' : 'no')

const deviceOf = (device: Device): AssistDevice => ({ id: device.id, did: device.did, name: device.name, code: device.sas ?? '' })

/**
 * The one line the person on this machine answers after comparing the helper's screen. `None` is a closed terminal: it
 * never counts as a yes, and each method has its own words for what that leaves behind.
 */
const compareAndAsk = (name: string, sas: string, scope: AssistScope) =>
  Effect.gen(function* () {
    const out = yield* Output
    yield* out.status(
      `helper ${name} is joining (${scope}) and shows code ${sas}; compare it with their screen, then answer. A different code means someone is between you: answer n.`,
    )
    const answered = yield* readLine
    return Option.map(answered, answer => answer === '' || answer === 'y' || answer === 'yes')
  })

/** The device a `devices.list` row names, or a failure that says what to do: every admitted helper is a device of ours. */
const deviceById = (kernel: KernelShape, id: string) =>
  Effect.gen(function* () {
    const listed = yield* kernel.invoke(devicesList, {}).pipe(Effect.mapError(cliErrors.renderError))
    const device = listed.devices.find(candidate => candidate.id === id)
    if (device === undefined)
      return yield* cliErrors.failure(
        `device ${id} vanished after confirmation`,
        'Run `mao devices list` to see the devices this installation holds, then start again.',
      )
    return device
  })

/**
 * Revokes the helper's device. `false` means it is still paired: the failure is printed with the command that revokes it
 * by hand, and the caller must not claim otherwise. It never fails, so stopping never leaves the terminal in an error.
 */
const revokeHelper = (args: { readonly kernel: KernelShape; readonly deviceId: string }) =>
  Effect.gen(function* () {
    const out = yield* Output
    return yield* args.kernel.invoke(devicesRevoke, { id: args.deviceId, confirm: true }).pipe(
      Effect.as(true),
      Effect.catch(error =>
        Effect.as(
          out.status(`the helper’s device could not be revoked: ${cliErrors.renderError(error).message} (run mao devices revoke ${args.deviceId} --yes)`),
          false,
        ),
      ),
    )
  })

/** Refuses a helper that paired through a link: its device exists already, so refusing it means revoking it. */
export const refuseLinkHelper = (args: { readonly kernel: KernelShape; readonly deviceId: string; readonly terminalClosed: boolean }) =>
  Effect.gen(function* () {
    const out = yield* Output
    const revoked = yield* revokeHelper(args)
    const why = args.terminalClosed ? 'the terminal closed before you compared the code' : 'refused'
    yield* out.status(
      revoked ? `${why}: the helper’s device is revoked and nothing ran` : `${why}: nothing ran, but the helper’s device stays paired until you revoke it`,
    )
  })

/**
 * The `link` method's host side, unchanged behavior: mint a one-time link, wait for the relay to report the device that
 * opened it, compare the code it shows, confirm it.
 */
const admitLink = (args: {
  readonly kernel: KernelShape
  readonly options: GetHelpOptions
  readonly paired: Deferred.Deferred<{ readonly deviceId: string; readonly name: string; readonly sas: string }>
  readonly serveFailed: Deferred.Deferred<string>
}) =>
  Effect.gen(function* () {
    const out = yield* Output
    const pairing = yield* args.kernel
      .invoke(devicesPair, {
        expose: [...AssistScopes.operations(args.options.scope)],
        ttlSeconds: pairingLinkTtlSeconds,
        deviceTtlSeconds: args.options.minutes * 60,
        confirm: true,
      })
      .pipe(Effect.mapError(cliErrors.renderError))
    yield* out.status(
      `pairing link ready for ${args.options.scope} (${args.options.minutes} min, helper admitted only after you compare its code). Send it to the helper: they join with \`mao join <link>\`.`,
    )
    yield* out.line(pairing.link)

    // Nothing links the two before a helper joins: the link is what the host handed over, and it expires.
    const joined = yield* Effect.raceFirst(
      Effect.timeoutOption(Deferred.await(args.paired), Duration.seconds(pairingLinkTtlSeconds)),
      Effect.flatMap(Deferred.await(args.serveFailed), message =>
        Effect.fail(
          cliErrors.failure(
            `the relay host stopped: ${message}`,
            'Check that the relay is reachable from here (mao relay status), then run mao get-help again.',
          ),
        ),
      ),
    )
    if (Option.isNone(joined)) {
      yield* out.status('no helper joined before the pairing link expired; nothing was admitted')
      return Option.none<Device>()
    }
    const helper = joined.value
    const answer = yield* compareAndAsk(helper.name, helper.sas, args.options.scope)
    if (answer._tag === 'None' || answer.value === false) {
      yield* refuseLinkHelper({ kernel: args.kernel, deviceId: helper.deviceId, terminalClosed: answer._tag === 'None' })
      return Option.none<Device>()
    }
    yield* args.kernel.invoke(devicesConfirm, { id: helper.deviceId, code: helper.sas }).pipe(Effect.mapError(cliErrors.renderError))
    return Option.some(yield* deviceById(args.kernel, helper.deviceId))
  })

/**
 * The `code` method's host side: a reusable code the helper pastes into `mao join`. The helper's screen then shows the
 * match code its own handshake fixed; this machine shows the same one for the owner to compare, and the decision is what
 * creates the device — nothing exists to admit before it.
 */
const admitCode = (args: { readonly kernel: KernelShape; readonly options: GetHelpOptions }) =>
  Effect.gen(function* () {
    const out = yield* Output
    const offer = yield* args.kernel
      .invoke(pairingOffer, {
        method: 'code',
        grant: { expose: [...AssistScopes.operations(args.options.scope)], deviceTtlSeconds: args.options.minutes * 60 },
        ttlSeconds: pairingLinkTtlSeconds,
      })
      .pipe(Effect.mapError(cliErrors.renderError))
    const code = offer.present.find(present => present.kind === 'code')?.value ?? ''
    if (code === '')
      return yield* cliErrors.failure(
        'the pairing code method offered nothing to show',
        'Enable the relay on this installation (`mao plugins enable relay`), then run mao get-help again.',
      )
    yield* out.status(
      `pairing code ready for ${args.options.scope} (${args.options.minutes} min, helper admitted only after you compare its code). Send the helper this line: they run \`mao join <code>\`.`,
    )
    yield* out.line(code)

    const asked = yield* args.kernel
      .invoke(pairingRequests, { method: 'code', offer: offer.id })
      .pipe(
        Effect.repeat({ until: requests => requests.length > 0, schedule: Schedule.spaced(requestPoll) }),
        Effect.timeoutOption(Duration.seconds(pairingLinkTtlSeconds)),
      )
    if (Option.isNone(asked)) {
      yield* out.status('no helper joined before the pairing code expired; nothing was admitted')
      return Option.none<Device>()
    }
    const request = asked.value[0]
    if (request === undefined) return Option.none<Device>()
    const answer = yield* compareAndAsk(request.name, request.code ?? '', args.options.scope)
    const admitted = answer._tag === 'Some' && answer.value
    const decided = yield* args.kernel
      .invoke(pairingDecide, { request: request.id, method: 'code', allow: admitted, confirm: true })
      .pipe(Effect.mapError(cliErrors.renderError))
    if (!admitted) {
      yield* out.status(
        answer._tag === 'None'
          ? 'the terminal closed before you compared the code: the helper was refused and no device was created'
          : 'refused: the helper was told no and no device was created',
      )
      return Option.none<Device>()
    }
    if (decided.deviceId === null)
      return yield* cliErrors.failure(
        'the pairing decision created no device',
        'Ask the helper for a fresh join (`mao join <code>`), then answer again on this screen.',
      )
    return Option.some(yield* deviceById(args.kernel, decided.deviceId))
  })

/**
 * The host's side of a help session: admit one helper with the chosen pairing method, then guard every call it makes
 * until the host stops. The helper's `mao join` is the other side; `mao get-help --invite` (a host with nothing
 * installed) is lane A3.
 */
const runSession = (args: {
  readonly kernel: KernelShape
  readonly runtime: Parameters<typeof relaySettings>[0]
  readonly session: AssistSessionShape
  readonly options: GetHelpOptions
  readonly auditPath: string
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const { kernel, runtime, session, options, auditPath } = args
      const out = yield* Output
      yield* requireRelay(runtime)
      /** The device paired in this session: cleanup revokes it, so stopping leaves no access behind. */
      const pairedDevice = yield* Ref.make<string | undefined>(undefined)
      const pendingPrompt = yield* Ref.make<AssistPrompt | undefined>(undefined)

      const cleanup = Effect.gen(function* () {
        yield* session.end('stopped')
        const id = yield* Ref.get(pairedDevice)
        if (id !== undefined) yield* revokeHelper({ kernel, deviceId: id })
        yield* out.status(`session ended; audit written to ${auditPath}`)
      })

      yield* Effect.gen(function* () {
        const paired = yield* Deferred.make<{ readonly deviceId: string; readonly name: string; readonly sas: string }>()
        const serveFailed = yield* Deferred.make<string>()
        yield* kernel.stream(relayServe, {}).pipe(
          Stream.runForEach((event): Effect.Effect<void> => {
            switch (event._tag) {
              case 'Connected':
                return out.status('relay connected; waiting for the helper to join')
              case 'Paired':
                return Deferred.succeed(paired, { deviceId: event.deviceId, name: event.name, sas: event.sas })
              case 'Disconnected':
                return out.status(`relay connection lost (${event.reason}); reconnecting`)
              default:
                return Effect.void
            }
          }),
          Effect.catchTag('RelayFailure', error => Deferred.succeed(serveFailed, error.message)),
          Effect.forkScoped,
        )

        const admittedDevice = options.method === 'link' ? yield* admitLink({ kernel, options, paired, serveFailed }) : yield* admitCode({ kernel, options })
        if (Option.isNone(admittedDevice)) return
        const admitted = admittedDevice.value
        yield* Ref.set(pairedDevice, admitted.id)
        yield* session.open(deviceOf(admitted))
        // The carrier the helper's handshake won on, as its own screen shows it: a direct path or the relay.
        const status = yield* kernel.invoke(relayStatus, {}).pipe(Effect.mapError(cliErrors.renderError))
        const path = status.devicePaths.find(each => each.deviceId === admitted.id)?.path
        yield* out.status(
          `session live for ${admitted.name}${path === undefined ? '' : ` (${describeCarrierPath(path)})`}: reads are logged, every change asks you. Press q then Enter (or Ctrl-C) to stop.`,
        )

        // The live log and the answer loop are separate: a change must not wait for the next log line to be printed.
        yield* liveLog(session).pipe(
          Stream.runForEach((event: AssistEvent) => {
            if (event._tag === 'Call') return out.status(event.line)
            if (event._tag === 'Prompt') return Effect.andThen(Ref.set(pendingPrompt, event.prompt), out.status(promptLine(event.prompt)))
            return Effect.void
          }),
          Effect.forkScoped,
        )

        while (true) {
          const read = yield* readLine
          // A closed terminal ends the session exactly like `q`: nobody is left to answer, and the helper's access must
          // not outlive the person who granted it. Reading EOF as an empty line here would spin this loop forever.
          if (Option.isNone(read)) {
            yield* out.status('the terminal closed: the session stops and the helper’s device is revoked')
            return
          }
          const line = read.value
          if (line === 'q' || line === 'quit' || line === 'stop') return
          const waiting = yield* Ref.getAndSet(pendingPrompt, undefined)
          if (waiting !== undefined) {
            if (line === '') {
              yield* Ref.set(pendingPrompt, waiting)
              yield* out.status('answer y, a (always this session) or n')
              continue
            }
            yield* session.decide(waiting, answerOf(line))
            continue
          }
          if (line === '') continue
          yield* out.status('nothing is waiting for an answer; q then Enter stops the session')
        }
      }).pipe(Effect.ensuring(cleanup))
    }),
  )

export const getHelp = (options: GetHelpOptions) =>
  Effect.gen(function* () {
    const out = yield* Output
    if (!Number.isInteger(options.minutes) || options.minutes < 1 || options.minutes > 525_600)
      return yield* cliErrors.failure(
        `--minutes must be between 1 and 525600 (one year), got ${options.minutes}`,
        'Pass a whole number of minutes, for example --minutes 60.',
      )
    const path = yield* Path.Path
    const project = yield* projectPath
    const now = yield* Clock.currentTimeMillis
    const auditPath = path.join(project, `mao-get-help-${new Date(now).toISOString().replace(/[:.]/gu, '-')}.log`)
    const session = yield* makeAssistSession({ scope: options.scope, trustSession: options.trustSession, auditPath })
    const answer = yield* consent(options, auditPath)
    if (answer === 'unattended')
      return yield* cliErrors.failure(
        'no terminal to ask for consent on',
        'A piped or scripted `mao get-help` starts nothing unless you pass --yes, because a help session lets someone else act on this machine.',
      )
    if (answer === 'refused') {
      yield* out.status('nothing started: no pairing link was minted and the helper’s access stays closed')
      return
    }
    yield* withCliRuntime(({ kernel, runtime }) => runSession({ kernel, runtime, session, options, auditPath }), {
      capabilities: ['tools', 'processes'],
      plugins: [assistPlugin({ session })],
    })
  })
