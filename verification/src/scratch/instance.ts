import { Host } from '@maocode/host'
import { makeOwners } from '@maocode/leftovers'
import { Deferred, Effect, FileSystem, Option, Path, Runtime, Schedule, Schema, Stream } from 'effect'
import { FetchHttpClient, HttpClient } from 'effect/http'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * One scratch maocode instance for verification: the real web dev entry (`apps/web/src/dev.ts`, kernel + transport +
 * Vite) on `--port 0` with its own `MAOCODE_HOME`, the scripted model and a sealed environment, so it can never read the
 * user's home, accounts or keys and never spends a token. It runs detached in its own process group; `down` signals that
 * group, removes the scratch directory and proves nothing that names it is left.
 */
export class ScratchFailure extends Schema.TaggedError<ScratchFailure>()('ScratchFailure', {
  message: Schema.String,
  hint: Schema.String,
}) {
  override readonly [Runtime.errorReported] = false
}

export const ScratchState = Schema.Struct({
  dir: Schema.String,
  home: Schema.String,
  project: Schema.String,
  user: Schema.String,
  scriptFile: Schema.String,
  log: Schema.String,
  evidence: Schema.String,
  url: Schema.String,
  wsUrl: Schema.String,
  devPid: Schema.Number,
  startedAt: Schema.String,
})
export type ScratchState = typeof ScratchState.Type

const decodeState = Schema.decodeUnknownEffect(Schema.fromJsonString(ScratchState))
const Ready = Schema.fromJsonString(Schema.Struct({ url: Schema.String, wsUrl: Schema.String, home: Schema.String }))

/** Scripted turns, answered in order by whichever process asks; no turn calls a provider. */
const scriptedTurns = Array.from({ length: 8 }, (_, index) => ({
  text: [`Scratch reply ${index + 1}: the scripted model answered without spending a token.`],
  usage: { inputTokens: 12, outputTokens: 14 },
}))

/** The shape `--turns` takes: a bare JSON array, as `MAOCODE_SCRIPTED_MODEL` reads it. */
const ScriptFile = Schema.fromJsonString(Schema.Array(Schema.Unknown))

/**
 * Writes the script the sealed model reads. `--turns` names a JSON array of turns to replay instead of the default
 * replies: a `toolCalls` turn makes the agent draw a real tool row, which fixed text cannot. The named file is copied
 * byte for byte once it decodes.
 */
const prepareScript = Effect.fn('scratch script')(function* (options: { readonly turns: string | undefined; readonly scriptFile: string }) {
  const fs = yield* FileSystem.FileSystem
  if (options.turns === undefined) {
    yield* fs
      .writeFileString(options.scriptFile, `${JSON.stringify(scriptedTurns, null, 2)}\n`)
      .pipe(Effect.mapError(platformError('could not write the scripted turns', 'Check the scratch directory, then retry.')))
    return
  }
  const text = yield* fs
    .readFileString(options.turns)
    .pipe(
      Effect.mapError(() =>
        fail(
          `--turns ${options.turns} does not exist (or cannot be read)`,
          'Pass a JSON file of scripted turns, an array like [{"toolCalls":[{"name":"read","params":{"path":"README.md"}}]},{"text":["Done."]}], or drop --turns for the default replies.',
        ),
      ),
    )
  yield* Schema.decodeUnknownEffect(ScriptFile)(text).pipe(
    Effect.mapError(error =>
      fail(
        `--turns ${options.turns} is not a JSON array of turns: ${error.message}`,
        'Write a JSON array of {"text": [...]} and/or {"toolCalls": [...]} objects (see `MAOCODE_SCRIPTED_MODEL`), or drop --turns for the default replies.',
      ),
    ),
  )
  yield* fs
    .copyFile(options.turns, options.scriptFile)
    .pipe(Effect.mapError(platformError(`could not copy --turns ${options.turns}`, 'Check both paths and their permissions, then retry.')))
})

/** The repository layout the scratch instance drives; resolved once from this module's location. */
const repoLayout = Effect.gen(function* () {
  const path = yield* Path.Path
  const root = path.resolve(path.dirname(yield* path.fromFileUrl(new URL(import.meta.url))), '..', '..', '..')
  return {
    root,
    webDirectory: path.join(root, 'apps', 'web'),
    dev: path.join(root, 'apps', 'web', 'src', 'dev.ts'),
    cli: path.join(root, 'apps', 'cli', 'src', 'main.ts'),
    results: path.join(root, 'verification', 'results', 'scratch'),
    featureMap: path.join(root, '.agents', 'skills', 'verify-maocode', 'references', 'feature-map.md'),
  }
})

const fail = (message: string, hint: string) => new ScratchFailure({ message, hint })

const platformError =
  (what: string, hint = 'Check the path and permissions, then retry.') =>
  (error: { readonly message: string }) =>
    fail(`${what}: ${error.message}`, hint)

/**
 * The only environment a scratch process sees: no provider key, no `~/.maocode`, no signed-in CLI profile. `HOME` is a
 * directory inside the scratch dir, so a CLI login probe finds nothing to adopt.
 */
const sealedEnvironment = (state: Pick<ScratchState, 'home' | 'user' | 'scriptFile'>) =>
  Effect.gen(function* () {
    const env = yield* (yield* Host).env
    const inherited = ['PATH', 'TMPDIR', 'LANG', 'TERM'].flatMap(name => {
      const value = env[name]
      return value === undefined ? [] : [[name, value] as const]
    })
    return {
      ...Object.fromEntries(inherited),
      HOME: state.user,
      MAOCODE_HOME: state.home,
      MAOCODE_SCRIPTED_MODEL: state.scriptFile,
      MAOCODE_OPEN: '0',
      NO_COLOR: '1',
      CI: '1',
    }
  })

const stateFile = (dir: string) => Effect.map(Path.Path, path => path.join(dir, 'state.json'))

/** `owned:scratch/<dir>`: the leftover id an abandoned scratch home is listed under. */
const scratchOwnershipId = (dir: string) => `owned:scratch/${dir}`

/** The marker inside a scratch home carrying that id: the ledger deletes a folder only while it holds one. */
const scratchMarkerFile = (dir: string) => `${dir}/owner`

/** The installation ledger a scratch home is recorded in: `MAOCODE_HOME`, else `$HOME/.maocode`, else none. */
const ledgerHome = Effect.gen(function* () {
  const env = yield* (yield* Host).env
  const explicit = env['MAOCODE_HOME']
  if (explicit !== undefined && explicit !== '') return Option.some(explicit)
  const home = env['HOME']
  return home === undefined || home === '' ? Option.none<string>() : Option.some(`${home}/.maocode`)
})

/**
 * Records the scratch home in the installation's ownership ledger, under the pid of this verifier: an instance nobody
 * took down (a crashed run, a killed shell) then shows up in `mao leftovers` as an owned scratch directory carrying its
 * marker, instead of sitting in the temporary folder unnoticed. Removal deletes the folder only while that marker still
 * names the record, and a start that cannot record still runs: an unrecorded instance beats one that never came up, so
 * the failure is logged instead of raised.
 */
const recordOwnership = (state: { readonly dir: string; readonly devPid: number; readonly home?: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const host = yield* Host
    const resolved = state.home === undefined ? yield* ledgerHome : Option.some(state.home)
    if (Option.isNone(resolved)) return Option.none<string>()
    const owners = makeOwners({ fs, path, home: resolved.value })
    const id = scratchOwnershipId(state.dir)
    const marker = scratchMarkerFile(state.dir)
    yield* fs.writeFileString(marker, `${id}\n`)
    yield* owners.record({
      kind: 'scratch',
      key: state.dir,
      title: `scratch instance ${path.basename(state.dir)}`,
      detail: `a verification scratch maocode instance at ${state.dir} (dev process group ${state.devPid})`,
      owner: { thread: null, by: { id: 'verification', kind: 'service' }, test: true, pid: host.pid, since: Date.now() },
      pid: null,
      command: null,
      path: state.dir,
      marker,
    })
    return Option.some(id)
  }).pipe(
    Effect.catchCause(cause =>
      Effect.as(
        Effect.logWarning('scratch: the instance could not be recorded in the ownership ledger; leftovers will not name it', { cause: String(cause) }),
        Option.none<string>(),
      ),
    ),
  )

/** Drops the record of a scratch home this command took down, so a clean teardown leaves nothing in the ledger. */
const disown = (dir: string, home?: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const resolved = home === undefined ? yield* ledgerHome : Option.some(home)
    if (Option.isNone(resolved)) return
    const owners = makeOwners({ fs, path, home: resolved.value })
    yield* owners.forget(scratchOwnershipId(dir))
  }).pipe(Effect.ignore)

const readState = (dir: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const file = yield* stateFile(dir)
    const text = yield* fs
      .readFileString(file)
      .pipe(
        Effect.mapError(() =>
          fail(
            `no scratch instance at ${dir} (${file} is missing)`,
            'Start one with `node verification/src/scratch/main.ts up`, or pass the --dir it printed.',
          ),
        ),
      )
    return yield* decodeState(text).pipe(
      Effect.mapError(error => fail(`${file} is not a scratch state: ${error.message}`, 'Run `down --dir` on it, then `up` again.')),
    )
  })

const tailOf = (text: string, lines = 15) => text.trim().split('\n').slice(-lines).join('\n')

/**
 * Starts the dev entry detached (its own process group, output in `dev.log`) and resolves once it printed `READY`. The
 * wait is on the log file's change events, raced against the process exiting.
 */
const up = Effect.fn('scratch up')(function* (options: {
  readonly evidence: string | undefined
  readonly readyTimeoutMs: number
  /** A JSON array of turns to replay instead of the default replies, so a tool call can be scripted. */
  readonly turns: string | undefined
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const host = yield* Host
  const layout = yield* repoLayout
  // Canonical path: on macOS `/var/…` and `/private/var/…` name the same directory but compare differently.
  const created = yield* fs.makeTempDirectory({ prefix: 'maocode-verify-' }).pipe(Effect.mapError(platformError('could not create the scratch directory')))
  const dir = yield* fs.realPath(created).pipe(Effect.mapError(platformError('could not resolve the scratch directory')))
  const stamp = new Date().toISOString().replace(/[:.]/gu, '-')
  const partial = {
    dir,
    home: path.join(dir, 'home'),
    project: path.join(dir, 'project'),
    user: path.join(dir, 'user'),
    scriptFile: path.join(dir, 'turns.json'),
    log: path.join(dir, 'dev.log'),
    evidence: path.resolve(options.evidence ?? path.join(layout.results, stamp)),
  }
  const prepare = Effect.gen(function* () {
    for (const directory of [partial.home, partial.project, partial.user, partial.evidence]) yield* fs.makeDirectory(directory, { recursive: true })
    yield* fs.writeFileString(partial.log, '')
  }).pipe(Effect.mapError(platformError(`could not prepare ${dir}`)))
  // A bad --turns file fails here, before the dev entry starts; the half-made scratch dir never outlives the attempt.
  yield* prepare.pipe(
    Effect.andThen(prepareScript({ turns: options.turns, scriptFile: partial.scriptFile })),
    Effect.onError(() => fs.remove(dir, { recursive: true }).pipe(Effect.ignore)),
  )

  const ready = yield* Deferred.make<typeof Ready.Type>()
  const scan = fs.readFileString(partial.log).pipe(
    Effect.map(text => text.split('\n').find(line => line.startsWith('READY '))),
    Effect.flatMap(line =>
      line === undefined
        ? Effect.void
        : Schema.decodeUnknownEffect(Ready)(line.slice('READY '.length)).pipe(Effect.flatMap(value => Deferred.succeed(ready, value))),
    ),
    Effect.ignore,
  )
  yield* fs.watch(partial.log).pipe(
    Stream.runForEach(() => scan),
    Effect.ignore,
    Effect.forkScoped,
  )

  const env = yield* sealedEnvironment(partial)
  // `exec` makes node the group leader whose pid we record; the shell only redirects its output to the log.
  const handle = yield* spawner
    .spawn(
      ChildProcess.make('/bin/sh', ['-c', 'exec "$@" >"$MAOCODE_VERIFY_LOG" 2>&1', 'sh', host.execPath, layout.dev, '--port', '0', '--home', partial.home], {
        cwd: layout.webDirectory,
        env: { ...env, MAOCODE_VERIFY_LOG: partial.log },
        extendEnv: false,
        stdin: 'ignore',
        stdout: 'ignore',
        stderr: 'ignore',
        detached: true,
      }),
    )
    .pipe(Effect.mapError(platformError('could not start the dev entry', 'Run `node apps/web/src/dev.ts --port 0 --home <dir>` by hand to see why.')))
  yield* scan
  const started = yield* Effect.raceFirst(
    Deferred.await(ready).pipe(Effect.map(value => Option.some(value))),
    handle.exitCode.pipe(
      Effect.map(() => Option.none<typeof Ready.Type>()),
      Effect.orElseSucceed(() => Option.none<typeof Ready.Type>()),
    ),
  ).pipe(
    // A cold Vite start on a loaded machine (12 agents) takes tens of seconds; the bound only catches a hung start.
    Effect.timeoutOption(`${options.readyTimeoutMs} millis`),
    Effect.map(Option.flatten),
  )
  if (Option.isNone(started)) {
    const log = yield* fs.readFileString(partial.log).pipe(Effect.orElseSucceed(() => ''))
    yield* host.signalGroup({ pid: Number(handle.pid), signal: 'SIGKILL' }).pipe(Effect.ignore)
    yield* fs.remove(dir, { recursive: true }).pipe(Effect.ignore)
    return yield* fail(
      `the dev entry did not print READY within ${options.readyTimeoutMs} ms (scratch removed). Last log lines:\n${tailOf(log)}`,
      'Fix what the log names (a missing dependency: `pnpm install`), or raise --ready-timeout-ms on a loaded machine.',
    )
  }
  // The instance must outlive this command: `unref` keeps the scope's release from killing its process group.
  yield* handle.unref
  const state: ScratchState = {
    ...partial,
    url: started.value.url,
    wsUrl: started.value.wsUrl,
    devPid: Number(handle.pid),
    startedAt: new Date().toISOString(),
  }
  yield* fs
    .writeFileString(yield* stateFile(dir), `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 })
    .pipe(Effect.mapError(platformError('could not write the state file')))
  // Recorded after the state exists, so a ledger row always names an instance that came up; `down` drops it again.
  yield* recordOwnership({ dir, devPid: state.devPid })
  return state
})

interface ProcessLine {
  readonly pid: number
  readonly ppid: number
  readonly command: string
}

/** `ps -axo pid=,ppid=,command=` output, one entry per process. */
const parseProcesses = (listing: string): ReadonlyArray<ProcessLine> =>
  listing.split('\n').flatMap(line => {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/u.exec(line)
    return match === null ? [] : [{ pid: Number(match[1]), ppid: Number(match[2]), command: match[3] ?? '' }]
  })

const shellWrapper = /^(?:\S*\/)?(?:ba|z|da|k)?sh\s+(?:-\S+\s+)*-c\s/u

/**
 * The processes a teardown must find gone: every one whose command line names `dir`, except the verifier itself, the
 * shells that launched it (`bash -c "… down --dir <dir>"` names the dir too), what it spawned (`ps`), and any
 * `sh -c` wrapper, which only names the dir in its script text; whatever such a wrapper started is still listed.
 */
const strayProcesses = (options: { readonly processes: ReadonlyArray<ProcessLine>; readonly self: number; readonly dir: string }) => {
  const parentOf = new Map(options.processes.map(entry => [entry.pid, entry.ppid] as const))
  const own = new Set<number>([options.self])
  for (let pid = parentOf.get(options.self); pid !== undefined && pid > 1 && !own.has(pid); pid = parentOf.get(pid)) own.add(pid)
  const descendsFromSelf = (pid: number): boolean => {
    for (let current: number | undefined = pid; current !== undefined && current > 1; current = parentOf.get(current)) if (current === options.self) return true
    return false
  }
  return options.processes.filter(
    entry => entry.command.includes(options.dir) && !own.has(entry.pid) && !descendsFromSelf(entry.pid) && !shellWrapper.test(entry.command),
  )
}

/** Process lines that name `dir`, apart from this verifier's own: what a complete teardown must leave empty. */
const leftovers = (dir: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const handle = yield* spawner.spawn(ChildProcess.make('ps', ['-axo', 'pid=,ppid=,command='], { stdin: 'ignore' }))
    const listing = yield* Stream.mkString(Stream.decodeText(handle.stdout))
    return strayProcesses({ processes: parseProcesses(listing), self: (yield* Host).pid, dir }).map(entry => `${entry.pid} ${entry.command}`)
  }).pipe(Effect.scoped, Effect.mapError(platformError('could not list processes', 'Check that `ps` is on PATH.')))

interface DownReport {
  readonly dir: string
  readonly signalled: boolean
  readonly killed: boolean
  readonly removed: boolean
  readonly leftovers: ReadonlyArray<string>
}

/** Stops the process group, removes the scratch directory, and fails when anything naming it survives. */
const down = Effect.fn('scratch down')(function* (options: { readonly dir: string; readonly dryRun: boolean }) {
  const fs = yield* FileSystem.FileSystem
  const host = yield* Host
  const state = yield* readState(options.dir)
  if (options.dryRun) return { dir: state.dir, signalled: false, killed: false, removed: false, leftovers: [] } satisfies DownReport
  const alive = yield* host.isGroupAlive(state.devPid)
  if (alive) yield* host.signalGroup({ pid: state.devPid, signal: 'SIGTERM' }).pipe(Effect.ignore)
  // No exit signal exists for a process this command did not start: poll its group, bounded, then force it.
  const stopped = yield* host
    .isGroupAlive(state.devPid)
    .pipe(Effect.repeat({ schedule: Schedule.spaced('100 millis'), until: running => !running }), Effect.timeoutOption('15 seconds'), Effect.map(Option.isSome))
  if (!stopped) yield* host.signalGroup({ pid: state.devPid, signal: 'SIGKILL' }).pipe(Effect.ignore)
  yield* fs.remove(state.dir, { recursive: true }).pipe(Effect.mapError(platformError(`could not remove ${state.dir}`)))
  // Nothing outlives its owner here any more: the ledger row goes with the directory it named.
  yield* disown(state.dir)
  const left = yield* leftovers(state.dir)
  const report: DownReport = { dir: state.dir, signalled: alive, killed: !stopped, removed: !(yield* fs.exists(state.dir)), leftovers: left }
  if (left.length > 0 || !report.removed)
    return yield* fail(
      `teardown left ${left.length} process(es) or the directory behind:\n${left.join('\n')}`,
      `Stop exactly these PIDs (never by pattern), then remove ${state.dir}.`,
    )
  return report
})

interface DoctorLine {
  readonly ok: boolean
  readonly what: string
  readonly fix: string
}

/** Read-only: is the instance up, served, and sealed onto the scripted model? */
const doctor = Effect.fn('scratch doctor')(function* (dir: string) {
  const fs = yield* FileSystem.FileSystem
  const host = yield* Host
  const state = yield* readState(dir)
  const lines: Array<DoctorLine> = []
  const alive = yield* host.isGroupAlive(state.devPid)
  lines.push({ ok: alive, what: `dev process group ${state.devPid} is running`, fix: `Read ${state.log}; run \`down --dir ${dir}\` then \`up\`.` })
  const page = yield* HttpClient.get(state.url).pipe(
    Effect.flatMap(response => Effect.map(response.text, text => response.status === 200 && text.includes('maocode-ws'))),
    Effect.provide(FetchHttpClient.layer),
    Effect.orElseSucceed(() => false),
  )
  lines.push({ ok: page, what: `${state.url} serves the app with its transport meta tags`, fix: `Read ${state.log}; the Vite server is not answering.` })
  const config = yield* fs.exists(`${state.home}/config.json`).pipe(Effect.orElseSucceed(() => false))
  lines.push({ ok: config, what: `MAOCODE_HOME ${state.home} holds the dev config`, fix: 'The dev entry did not write its config; restart the instance.' })
  const scripted = (yield* fs.readFileString(state.log).pipe(Effect.orElseSucceed(() => ''))).includes('scripted: true')
  lines.push({
    ok: scripted,
    what: 'the kernel booted on the scripted model (no provider, no tokens)',
    fix: `MAOCODE_SCRIPTED_MODEL was not read; check ${state.scriptFile}.`,
  })
  return { state, lines }
})

/** One scratch instance's lifecycle and the sealed environment every process it starts runs in. */
export class Scratch {
  static readonly layout = repoLayout
  static readonly scriptedTurns = scriptedTurns
  static readonly prepareScript = prepareScript
  static readonly sealedEnvironment = sealedEnvironment
  static readonly stateFile = stateFile
  static readonly readState = readState
  static readonly up = up
  static readonly down = down
  static readonly doctor = doctor
  static readonly leftovers = leftovers
  static readonly scratchOwnershipId = scratchOwnershipId
  static readonly scratchMarkerFile = scratchMarkerFile
  static readonly recordOwnership = recordOwnership
  static readonly disown = disown
  static readonly parseProcesses = parseProcesses
  static readonly strayProcesses = strayProcesses
}
