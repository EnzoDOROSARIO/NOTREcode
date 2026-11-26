import {
  type AssistDevice,
  type AssistEvent,
  type AssistPrompt,
  assistPlugin,
  AssistScopes,
  liveLog,
  makeAssistSession,
  type AssistScope,
  type AssistSessionShape,
} from '@maocode/assist'
import type { KernelShape } from '@maocode/kernel'
import { RelayOptions } from '@maocode/relay/config'
import { type Device, devicesConfirm, devicesList, devicesPair, devicesRevoke, relayServe } from '@maocode/relay/contracts'
import { Clock, Deferred, Duration, Effect, Option, Path, Ref, Schema, Stdio, Stream, Terminal } from 'effect'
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
  /** `link` today; `code` lands with the relay's `pairing.offer` method (lane R4). */
  readonly method: 'link' | 'code'
}

const pairingLinkTtlSeconds = 600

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
 * The host's side of a help session: pair a helper with `confirm: true`, compare the match code, then guard every call
 * until the host stops. `mao get-help --invite` (a host with nothing installed) is lane A3; the helper's `mao join` is
 * lane A4. This command is the installed host, on the existing relay `link` pairing.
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
        if (id !== undefined) {
          yield* kernel.invoke(devicesRevoke, { id, confirm: true }).pipe(
            Effect.tapError(error =>
              out.status(`the helper’s device could not be revoked: ${cliErrors.renderError(error).message} (run mao devices revoke ${id} --yes)`),
            ),
            // Stopping must not leave the terminal in an error state: the hint above says how to revoke by hand.
            Effect.ignore({ log: 'Debug' }),
          )
        }
        yield* out.status(`session ended; audit written to ${auditPath}`)
      })

      yield* Effect.gen(function* () {
        const pairing = yield* kernel
          .invoke(devicesPair, {
            expose: [...AssistScopes.operations(options.scope)],
            ttlSeconds: pairingLinkTtlSeconds,
            deviceTtlSeconds: options.minutes * 60,
            confirm: true,
          })
          .pipe(Effect.mapError(cliErrors.renderError))
        yield* out.status(
          `pairing link ready for ${options.scope} (${options.minutes} min, helper admitted only after you compare its code). Send it to the helper: they join with \`mao relay pair <link>\` until \`mao join\` lands (lane A4).`,
        )
        yield* out.line(pairing.link)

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

        // Nothing links the two before a helper joins: the link is what the host handed over, and it expires.
        const joined = yield* Effect.raceFirst(
          Effect.timeoutOption(Deferred.await(paired), Duration.seconds(pairingLinkTtlSeconds)),
          Effect.flatMap(Deferred.await(serveFailed), message =>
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
          return
        }
        const helper = joined.value
        yield* out.status(
          `helper ${helper.name} is joining and shows code ${helper.sas}; compare it with their screen, then answer. A different code means someone is between you: answer n.`,
        )
        const answered = yield* readLine
        const admitted = Option.match(answered, { onNone: () => false, onSome: answer => answer === '' || answer === 'y' || answer === 'yes' })
        if (!admitted) {
          yield* kernel.invoke(devicesRevoke, { id: helper.deviceId, confirm: true }).pipe(Effect.ignore({ log: 'Debug' }))
          yield* out.status(
            Option.isNone(answered)
              ? 'the terminal closed before you compared the code: the helper’s device is revoked and nothing ran'
              : 'refused: the helper’s device is revoked and nothing ran',
          )
          return
        }
        yield* kernel.invoke(devicesConfirm, { id: helper.deviceId, code: helper.sas }).pipe(Effect.mapError(cliErrors.renderError))
        const listed = yield* kernel.invoke(devicesList, {}).pipe(Effect.mapError(cliErrors.renderError))
        const admittedDevice = listed.devices.find(device => device.id === helper.deviceId)
        if (admittedDevice === undefined)
          return yield* cliErrors.failure(
            `device ${helper.deviceId} vanished after confirmation`,
            'Run `mao devices list` to see the devices this installation holds, then start again.',
          )
        yield* Ref.set(pairedDevice, admittedDevice.id)
        yield* session.open(deviceOf(admittedDevice))
        yield* out.status(`session live for ${admittedDevice.name}: reads are logged, every change asks you. Press q then Enter (or Ctrl-C) to stop.`)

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
          // A closed terminal ends the session exactly like `q`: nobody is left to answer, and the helper’s access must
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
    if (options.method !== 'link')
      return yield* cliErrors.failure(
        'this build only pairs with `--method link`',
        'The reusable match-code door (`--method code`) lands with the relay’s `pairing.offer` method; for now use --method link.',
      )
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
