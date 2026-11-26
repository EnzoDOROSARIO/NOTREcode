import { Host, type HostShape } from '@maocode/host'
import { ConfigStores, runtimePaths } from '@maocode/runtime'
import { Effect, FileSystem, Option, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { cliErrors } from '../errors.ts'
import { Output, type OutputShape } from '../output.ts'

/**
 * `mao serve install`: the no-root VPS path. A release binary plus a systemd **user** unit (a launchd agent on macOS),
 * written with this binary and the host/port the installation already uses. The VPS trial had to hand-write that unit,
 * and two of its findings live only in the unit: systemd's default `KillMode=control-group` kills the detached process
 * supervisor on every `mao serve` restart (F2), and a linger-less user unit stops at logout and never starts at boot (F10).
 *
 * `mao serve` drains on SIGTERM/SIGINT and exits 0, so a plain `Restart=on-failure` unit needs no `SuccessExitStatus`.
 */

/** The service manager this platform has, or `undefined` where maocode ships no unit for it. */
export type ServiceFlavor = 'systemd' | 'launchd'

const flavorOf = (platform: string): ServiceFlavor | undefined => (platform === 'linux' ? 'systemd' : platform === 'darwin' ? 'launchd' : undefined)

/** The unit or agent name, shared by the file, the service manager and the messages. */
const serviceName = 'maocode-serve'

/** What the unit runs: this executable, then `serve --host … --port …` (a Node checkout adds its script argument). */
export interface ServiceCommand {
  readonly executable: string
  readonly args: ReadonlyArray<string>
}

export interface ServiceUnitOptions {
  readonly command: ServiceCommand
  /** The installation home, pinned in the environment so the service reads the same config the install read. */
  readonly home: string
  /** The address in the description: `127.0.0.1`, a tailnet address, … */
  readonly host: string
  readonly port: number
}

/** systemd's ExecStart quoting: plain arguments as-is, anything with a space, quote or special character double-quoted. */
const systemdArgument = (argument: string): string =>
  /^[A-Za-z0-9_./:@%+,=-]+$/u.test(argument) ? argument : `"${argument.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`

/** The user unit: one file, no root, `systemctl --user` from the account that installed it. */
const systemdUnit = (options: ServiceUnitOptions): string => {
  const execStart = [options.command.executable, ...options.command.args].map(systemdArgument).join(' ')
  return `[Unit]
Description=maocode server (mao serve on ${options.host}:${options.port})
After=network-online.target

[Service]
Type=simple
WorkingDirectory=%h
Environment=NO_COLOR=1
Environment=MAOCODE_HOME=${options.home}
ExecStart=${execStart}
Restart=on-failure
RestartSec=5
# F2: a restart must not kill the detached process supervisor (or the dev servers it runs). They live in this unit's
# cgroup, and systemd's default KillMode=control-group sends SIGTERM to every one of them.
KillMode=process

[Install]
WantedBy=default.target
`
}

const xmlEscape = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;')

/**
 * The macOS agent. launchd has no linger: a user agent starts at login, not at boot, and needs no root step. The
 * `KeepAlive` form restarts on a non-zero exit, the launchd spelling of `Restart=on-failure`.
 */
const launchdAgent = (options: ServiceUnitOptions): string => {
  const argumentsXml = [options.command.executable, ...options.command.args].map(argument => `    <string>${xmlEscape(argument)}</string>`).join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.maocode.serve</string>
  <key>ProgramArguments</key>
  <array>
${argumentsXml}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>NO_COLOR</key>
    <string>1</string>
    <key>MAOCODE_HOME</key>
    <string>${xmlEscape(options.home)}</string>
  </dict>
  <key>WorkingDirectory</key>
  <string>${xmlEscape(options.home)}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>StandardOutPath</key>
  <string>${xmlEscape(options.home)}/logs/serve.log</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(options.home)}/logs/serve.log</string>
</dict>
</plist>
`
}

/** The unit file or plist name, which removal and the tests both need. */
const fileNameOf = (flavor: ServiceFlavor): string => (flavor === 'systemd' ? `${serviceName}.service` : 'com.maocode.serve.plist')

const labelOf = (flavor: ServiceFlavor): string => (flavor === 'systemd' ? `${serviceName}.service` : 'com.maocode.serve')

/** Where a user installs it: `$XDG_CONFIG_HOME/systemd/user` (else `~/.config/systemd/user`), or `~/Library/LaunchAgents`.
 *
 * The OS user's home, never the installation home: systemd and launchd only read their own directory, and MAOCODE_HOME
 * relocates maocode's data. The VPS trial wrote the unit under the installation home and `systemctl --user enable`
 * answered `Unit maocode-serve.service does not exist`.
 */
const unitsDirectory = (input: { readonly flavor: ServiceFlavor; readonly userHome: string; readonly xdgConfigHome: string | undefined }): string =>
  input.flavor === 'launchd' ? `${input.userHome}/Library/LaunchAgents` : `${input.xdgConfigHome ?? `${input.userHome}/.config`}/systemd/user`

/** The exact command that turns linger on (literal `$USER`, so it copy-pastes from any shell). */
const lingerCommand = 'sudo loginctl enable-linger $USER'

/** The unit text and the paths it lives at: pure, so the tests name the same functions the command writes with. */
export const serveUnit = { flavorOf, fileNameOf, unitsDirectory, systemdUnit, launchdAgent, lingerCommand } as const

export interface InstallOptions {
  readonly now: boolean
  readonly remove: boolean
  /** Write (or delete) the unit here instead of the user's service directory; never touches the service manager. */
  readonly directory: string | undefined
  readonly host: string | undefined
  readonly port: number | undefined
}

const InstallationHints = Schema.Struct({
  server: Schema.optionalKey(Schema.Struct({ host: Schema.optionalKey(Schema.String), port: Schema.optionalKey(Schema.Int) })),
})

/** The host/port `mao serve` would bind with no flags, and the home the unit pins: the config the install reads. */
const serverHints = Effect.gen(function* () {
  const paths = yield* runtimePaths({ project: null })
  const store = yield* ConfigStores.file({ home: paths.home })
  const document = Option.getOrElse(yield* store.read({ scope: 'installation' }), () => ({}))
  const hints: Schema.Schema.Type<typeof InstallationHints> = Option.getOrElse(Schema.decodeUnknownOption(InstallationHints)(document), () => ({}))
  return { home: paths.home, host: hints.server?.host, port: hints.server?.port }
})

type FailureCode = Parameters<typeof cliErrors.failure>[2]

const failure = (message: string, hint: string, code: FailureCode = 'not_applied') => cliErrors.failure(message, hint, code)

/** One external command: its exit code and both streams. A process the platform cannot spawn is a failure with its message. */
const runProcess = (argv: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const [binary = '', ...rest] = argv
      const child = yield* spawner.spawn(ChildProcess.make(binary, [...rest], { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' }))
      const streams = yield* Effect.all([child.stdout.pipe(Stream.decodeText(), Stream.mkString), child.stderr.pipe(Stream.decodeText(), Stream.mkString)], {
        concurrency: 'unbounded',
      })
      return { code: Number(yield* child.exitCode), output: streams.join('') }
    }),
  ).pipe(Effect.catchTag('PlatformError', error => Effect.succeed({ code: 1, output: error.message })))

/** The current executable as argv: a Node checkout passes its script, a compiled binary is its own argv[0]. */
const currentCommand = (host: HostShape, args: ReadonlyArray<string>): ServiceCommand => ({
  executable: host.execPath,
  args: host.script === undefined ? args : [host.script, ...args],
})

const serviceArgs = (resolved: { readonly host: string; readonly port: number }) => ['serve', '--host', resolved.host, '--port', String(resolved.port)]

/** `mao serve install`: resolve the address, write the unit, report linger, act only when `--now`/`--remove` asks. */
export const installServe = (options: InstallOptions) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const host = yield* Host
    const out = yield* Output
    const flavor = flavorOf(host.platform)
    if (flavor === undefined)
      return yield* failure(
        `mao serve install writes a systemd user unit or a launchd agent, and this is ${host.platform}`,
        'On another OS, run `mao serve` under its own supervisor; the command it must run is `mao serve --host <address> --port <port>`.',
      )
    const hints = yield* serverHints
    const environment = yield* host.env
    const userHome = environment.HOME
    if (userHome === undefined || userHome.length === 0)
      return yield* failure(
        'cannot find the OS user config directory: HOME is not set',
        'Set HOME to your account home, or pass --dir to write the unit yourself.',
        'config_invalid',
      )
    const resolved = { host: options.host ?? hints.host ?? '127.0.0.1', port: options.port ?? hints.port ?? 7340 }
    const directory = options.directory ?? unitsDirectory({ flavor, userHome, xdgConfigHome: environment.XDG_CONFIG_HOME ?? undefined })
    const file = path.join(directory, fileNameOf(flavor))
    const runnable = currentCommand(host, serviceArgs(resolved))
    const unit = { command: runnable, home: hints.home, host: resolved.host, port: resolved.port }

    if (options.remove) {
      // The service manager first, while the file still names the unit; then the file; then the supervisor the unit leaves.
      if (options.directory === undefined) yield* disable({ flavor, out })
      yield* fs
        .remove(file, { force: true })
        .pipe(
          Effect.mapError(error =>
            failure(
              `cannot delete the ${flavor === 'systemd' ? 'unit' : 'agent'} ${file}: ${error.message}`,
              'Remove it yourself only if `mao serve install` did not write it; then run `mao processes shutdown --yes` in this home.',
            ),
          ),
        )
      yield* out.line(`${flavor === 'systemd' ? 'unit' : 'agent'}: removed ${file}`)
      if (options.directory === undefined) yield* stopSupervisor({ host, out })
      return
    }

    yield* fs
      .makeDirectory(directory, { recursive: true })
      .pipe(
        Effect.mapError(error =>
          failure(`cannot create ${directory}: ${error.message}`, 'Check that you own that directory, then retry; or pass --dir to write elsewhere.'),
        ),
      )
    const text = flavor === 'systemd' ? systemdUnit(unit) : launchdAgent(unit)
    yield* fs
      .writeFileString(file, text)
      .pipe(Effect.mapError(error => failure(`cannot write ${file}: ${error.message}`, 'Check that you own that directory, then retry.')))
    yield* out.line(`${flavor === 'systemd' ? 'unit' : 'agent'}: wrote ${file}`)
    yield* out.line(`exec: ${runnable.executable} ${runnable.args.join(' ')}`)
    if (resolved.host === '0.0.0.0' || resolved.host === '::')
      yield* out.status(
        `address: ${resolved.host} is a wildcard, which a browser cannot open: pass --host <the address this machine is reached at> so \`mao web login\` has an origin to mint for`,
      )
    yield* lingerReport({ flavor, host, out })
    const tokens = yield* installationTokens
    if (tokens === 0) yield* out.status('credentials: server.tokens is empty; run `mao serve` once before starting the unit, or it will refuse the bind')
    if (options.now && options.directory === undefined) yield* enable({ flavor, file, out })
    if (!options.now && options.directory === undefined)
      yield* out.status(
        flavor === 'systemd'
          ? `next: systemctl --user daemon-reload && systemctl --user enable --now ${labelOf(flavor)} (or re-run with --now)`
          : `next: launchctl bootstrap gui/$(id -u) ${file} (or re-run with --now)`,
      )
  })

const installationTokens = Effect.gen(function* () {
  const paths = yield* runtimePaths({ project: null })
  const store = yield* ConfigStores.file({ home: paths.home })
  const document = Option.getOrElse(yield* store.read({ scope: 'installation' }), () => ({}))
  const tokens = Schema.decodeUnknownOption(
    Schema.Struct({ server: Schema.optionalKey(Schema.Struct({ tokens: Schema.optionalKey(Schema.Array(Schema.Unknown)) })) }),
  )(document)
  return Option.match(tokens, { onNone: () => 0, onSome: value => value.server?.tokens?.length ?? 0 })
})

/** systemd's linger, or launchd's "no such switch": a Mac starts the agent at login and needs no root step. */
const lingerReport = (input: { readonly flavor: ServiceFlavor; readonly host: HostShape; readonly out: OutputShape }) =>
  Effect.gen(function* () {
    if (input.flavor === 'launchd') {
      yield* input.out.status('linger: not applicable (launchd starts the agent at login; there is no boot-without-login switch)')
      return
    }
    const fs = yield* FileSystem.FileSystem
    const user = (yield* input.host.env).USER
    const enabled = user === undefined || user === '' ? true : yield* fs.exists(`/var/lib/systemd/linger/${user}`)
    yield* input.out.status(
      enabled
        ? 'linger: on — this service starts at boot and keeps running after logout'
        : `linger: off — run \`${lingerCommand}\` so it starts at boot and keeps running after logout`,
    )
  })

/** Turns the user unit on and starts it, failing with the manager's own words so the fix is visible. */
const enable = (input: { readonly flavor: ServiceFlavor; readonly file: string; readonly out: OutputShape }) =>
  Effect.gen(function* () {
    if (input.flavor === 'systemd') {
      yield* expectOk(['systemctl', '--user', 'daemon-reload'], 'systemctl --user daemon-reload')
      yield* expectOk(['systemctl', '--user', 'enable', '--now', labelOf(input.flavor)], 'systemctl --user enable --now maocode-serve.service')
      yield* input.out.line(`systemd: enabled and started ${labelOf(input.flavor)}`)
      return
    }
    const uid = (yield* expectOk(['id', '-u'], 'id -u')).trim()
    yield* expectOk(['launchctl', 'bootstrap', `gui/${uid}`, input.file], `launchctl bootstrap gui/${uid} ${input.file}`)
    yield* input.out.line('launchd: loaded com.maocode.serve')
  })

const disable = (input: { readonly flavor: ServiceFlavor; readonly out: OutputShape }) =>
  Effect.gen(function* () {
    if (input.flavor === 'systemd') {
      const stopped = yield* runProcess(['systemctl', '--user', 'disable', '--now', labelOf(input.flavor)])
      if (stopped.code !== 0) yield* input.out.status(`systemd: disable answered ${stopped.code}: ${stopped.output.trim()}`)
      else yield* input.out.line(`systemd: disabled and stopped ${labelOf(input.flavor)}`)
      return
    }
    const uid = yield* runProcess(['id', '-u'])
    const booted = yield* runProcess(['launchctl', 'bootout', `gui/${uid.output.trim()}/com.maocode.serve`])
    if (booted.code !== 0) yield* input.out.status(`launchd: bootout answered ${booted.code}: ${booted.output.trim()}`)
    else yield* input.out.line('launchd: unloaded com.maocode.serve')
  })

/** `mao processes shutdown --yes` through this binary: the detached supervisor outlives `mao serve` (F2's fix). */
const stopSupervisor = (input: { readonly host: HostShape; readonly out: OutputShape }) =>
  Effect.gen(function* () {
    const command = currentCommand(input.host, ['processes', 'shutdown', '--yes'])
    const result = yield* runProcess([command.executable, ...command.args])
    if (result.code !== 0) {
      yield* input.out.status(
        `supervisor: not stopped (exit ${result.code}); if a process supervisor still runs, stop it with \`mao processes shutdown --yes\`.\n${result.output.trim()}`,
      )
      return
    }
    yield* input.out.line('supervisor: stopped every process it ran')
  })

const expectOk = (argv: ReadonlyArray<string>, display: string) =>
  Effect.gen(function* () {
    const result = yield* runProcess(argv)
    if (result.code === 0) return result.output
    return yield* failure(
      `\`${display}\` failed (exit ${result.code}): ${result.output.trim()}`,
      'Run it yourself to see the full error; on a machine without a user systemd manager, pass --dir to write the unit only.',
    )
  })
