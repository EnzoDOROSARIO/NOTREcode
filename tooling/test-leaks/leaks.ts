import { Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Host } from '../../packages/host/src/index.ts'

/**
 * Finds the processes a test run leaked: a pid alive after the run whose command line names a temporary home the test
 * harnesses created and this run already deleted (39 orphaned supervisor daemons, ~3 GB, survived one night that way —
 * the incident behind the supervisor fix). It only reports: nothing here signals, kills or removes a process (executor
 * rule 10), and a scan that cannot read the process list, the temp root or a prefix source fails closed instead of
 * passing blind.
 */

/** One line of a process snapshot: the pid and the command line as the OS reports it. */
export interface NamedProcess {
  readonly pid: number
  readonly command: string
}

/** A child that outlived its test, still naming a temporary home whose directory is gone. */
export interface LeakedProcess extends NamedProcess {
  readonly home: string
}

/** How to read one snapshot: where test homes live, how the harnesses name them, and which pids predate the run. */
export interface LeakLookup {
  readonly output: string
  readonly roots: ReadonlyArray<string>
  readonly prefixes: ReadonlyArray<string>
  /** `false` once the home is gone: a home that still exists belongs to a test that is still running. */
  readonly gone: (home: string) => boolean
  /** Pids present before this run started: another run's leftovers are not this run's leak. */
  readonly known?: ReadonlySet<number>
}

/** The scan itself failed: the run fails with the reason instead of reporting "nothing leaked" from a partial view. */
export class TestLeakScanFailed extends Schema.TaggedError<TestLeakScanFailed>()('TestLeakScanFailed', {
  message: Schema.String,
  hint: Schema.String,
}) {}

const pathSeparator = /[\\/]/u
const leadingSeparators = /^[\\/]+/u
const processLine = /^\s*(\d+)\s+(.+?)\s*$/u
const homeFlag = /--home(?:=|\s+)(?:"([^"]+)"|'([^']+)'|(\S+))/gu
const prefixLiteral = /prefix:\s*['"`]([^'"`$]*)/gu

const firstSegment = (child: string, parent: string): string | undefined => {
  if (child === parent) return undefined
  if (!child.startsWith(parent)) return undefined
  const rest = child.slice(parent.length).replace(leadingSeparators, '')
  return rest === '' ? undefined : rest.split(pathSeparator)[0]
}

const lastSegment = (child: string) =>
  child
    .split(pathSeparator)
    .filter(segment => segment !== '')
    .at(-1) ?? ''

const readText = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    return yield* fs.readFileString(file).pipe(
      Effect.mapError(
        error =>
          new TestLeakScanFailed({
            message: `could not read ${file} while finding the test temporary-home prefixes: ${error.message}`,
            hint: 'Keep the test directories readable; a prefix the scan cannot read is a home it cannot recognize, so the run must not pass.',
          }),
      ),
    )
  })

const filesMatching = (root: string, pattern: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const found = yield* fs.glob(pattern, { root }).pipe(
      Effect.mapError(
        error =>
          new TestLeakScanFailed({
            message: `could not list ${pattern} under ${root} while finding the test temporary-home prefixes: ${error.message}`,
            hint: 'Keep the test directories readable; a prefix the scan cannot read is a home it cannot recognize, so the run must not pass.',
          }),
      ),
    )
    return found.map(file => path.join(root, file))
  })

const listProcesses = Effect.scoped(
  Effect.gen(function* () {
    const host = yield* Host
    if (host.platform !== 'darwin' && host.platform !== 'linux')
      return yield* new TestLeakScanFailed({
        message: `the test-leak check has no process listing for ${host.platform}`,
        hint: 'Add the platform command to tooling/test-leaks/leaks.ts. Until then a run on it cannot prove what it left behind, so it fails instead of passing.',
      })
    const failure = (reason: string) =>
      new TestLeakScanFailed({
        message: `could not list the running processes with \`ps\`: ${reason}`,
        hint: 'A run whose leftovers the check cannot see is not a pass; fix `ps` on this machine and re-run.',
      })
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const handle = yield* spawner.spawn(ChildProcess.make('ps', ['-A', '-ww', '-o', 'pid=', '-o', 'command='], { forceKillAfter: '2 seconds' })).pipe(
      Effect.timeout('30 seconds'),
      Effect.mapError(error => failure(String(error))),
    )
    const [exitCode, output] = yield* Effect.all([handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout))], {
      concurrency: 'unbounded',
    }).pipe(
      Effect.timeout('30 seconds'),
      Effect.mapError(error => failure(String(error))),
    )
    if (Number(exitCode) !== 0) return yield* failure(`it exited ${Number(exitCode)}`)
    return output
  }),
)

/** The `mkdtemp` parents a test home can sit under: the process's temp directory, its real path, and the usual roots. */
const temporaryRoots = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const probe = yield* fs.makeTempDirectory({ prefix: 'maocode-test-leaks-' }).pipe(
    Effect.mapError(
      error =>
        new TestLeakScanFailed({
          message: `could not create a temporary directory to find the temporary root: ${error.message}`,
          hint: 'Check TMPDIR and free space; without a temporary root the leak check has nothing to scan and must not pass.',
        }),
    ),
  )
  const root = path.dirname(probe)
  const real = yield* fs.realPath(root).pipe(Effect.orElseSucceed(() => root))
  yield* fs.remove(probe, { recursive: true, force: true }).pipe(Effect.ignore)
  return [root, real, '/tmp', '/private/tmp', '/var/tmp', '/private/var/tmp']
})

/** The test temporary-home prefixes: every `prefix: '…'` of a test, a test harness, or the verification checks. */
const prefixesOf = (repoRoot: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const groups: ReadonlyArray<readonly [string, string]> = [
      [repoRoot, 'acceptance/test/**/*.ts'],
      [repoRoot, 'evals/test/**/*.ts'],
      [repoRoot, 'deploy/test/**/*.ts'],
      [repoRoot, 'docs/test/**/*.ts'],
      [repoRoot, 'docs/guide/*/test/**/*.ts'],
      [repoRoot, 'verification/test/**/*.ts'],
      [repoRoot, 'verification/src/**/*.ts'],
      [repoRoot, 'tooling/*/test/**/*.ts'],
      [repoRoot, 'poc/*/test/**/*.ts'],
      ...[path.join(repoRoot, 'packages'), path.join(repoRoot, 'plugins'), path.join(repoRoot, 'apps')].map(
        directory => [directory, '*/test/**/*.ts'] as const,
      ),
    ]
    const files = yield* Effect.forEach(groups, ([root, pattern]) => filesMatching(root, pattern), { concurrency: 4 }).pipe(
      Effect.map(found => [...new Set(found.flat())]),
    )
    const sources = yield* Effect.forEach(files, readText, { concurrency: 16 })
    const prefixes = new Set<string>()
    for (const source of sources) for (const prefix of TestLeaks.tempPrefixesNamed(source)) prefixes.add(prefix)
    return [...prefixes]
  })

/** The process snapshot a test run is judged by: pids at the start, then the leaks it left behind. */
export class TestLeaks {
  /** `ps -A -o pid= -o command=` output, one process per pid line; a header or an empty line is not a process. */
  static readonly namedProcesses = (output: string): ReadonlyArray<NamedProcess> =>
    output.split('\n').flatMap(line => {
      const match = processLine.exec(line)
      const pid = Number(match?.[1] ?? Number.NaN)
      const command = match?.[2]
      return command === undefined || Number.isNaN(pid) ? [] : [{ pid, command }]
    })

  /** The values a command line passes to `--home`: how a supervisor names the installation whose control files it polls. */
  static readonly homesNamed = (command: string): ReadonlyArray<string> =>
    [...command.matchAll(homeFlag)].flatMap(match => {
      const home = match[1] ?? match[2] ?? match[3]
      return home === undefined ? [] : [home]
    })

  /**
   * The literal start of each `prefix: '…'` a source file passes to `makeTempDirectory*`. A template keeps its literal
   * part (`mao-share-${name}-` → `mao-share-`), which is the part a `mkdtemp` directory name keeps.
   */
  static readonly tempPrefixesNamed = (source: string): ReadonlyArray<string> =>
    [...source.matchAll(prefixLiteral)].flatMap(match => {
      const prefix = match[1]
      return prefix === undefined || prefix === '' ? [] : [prefix]
    })

  /**
   * True when `home` is a temporary home a test harness made (`/var/folders/…/T/maocode-cli-JehgtG/home`): it sits under
   * a temporary root, and either the `mkdtemp` directory or the home's own leaf carries one of the harnesses' prefixes.
   */
  static readonly isTestTemporaryHome = (options: {
    readonly home: string
    readonly roots: ReadonlyArray<string>
    readonly prefixes: ReadonlyArray<string>
  }): boolean =>
    options.roots.some(root => {
      const created = firstSegment(options.home, root)
      if (created === undefined) return false
      const leaf = lastSegment(options.home)
      return options.prefixes.some(prefix => created.startsWith(prefix) || leaf.startsWith(prefix))
    })

  /** The leaked processes one snapshot names: known pids skipped, live homes skipped, one row per pid and home. */
  static readonly leakedOf = (lookup: LeakLookup): ReadonlyArray<LeakedProcess> => {
    const seen = new Set<string>()
    const leaked: Array<LeakedProcess> = []
    for (const named of TestLeaks.namedProcesses(lookup.output)) {
      if (lookup.known?.has(named.pid) === true) continue
      for (const home of TestLeaks.homesNamed(named.command)) {
        if (!TestLeaks.isTestTemporaryHome({ home, roots: lookup.roots, prefixes: lookup.prefixes })) continue
        if (!lookup.gone(home)) continue
        const key = `${named.pid}:${home}`
        if (seen.has(key)) continue
        seen.add(key)
        leaked.push({ pid: named.pid, command: named.command, home })
      }
    }
    return leaked
  }

  /** The failure a run ends with: every pid, why it matters, and how to stop exactly what leaked (never a wildcard). */
  static readonly leakReport = (leaked: ReadonlyArray<LeakedProcess>): string =>
    [
      `${leaked.length} process(es) survived this test run, still naming a test temporary home this run deleted:`,
      ...leaked.map(named => `  ${named.pid}  ${named.command}`),
      '',
      'A leaked child keeps its memory, ports and file handles alive (one night of test runs left 39 supervisor daemons, ~3 GB, one per deleted MAOCODE_HOME). The fix makes that supervisor exit when its home is gone; any other process kind still needs a finalizer that stops it.',
      'Recovery: read each pid with `ps -p <pid> -o command=`, then stop only the pids you started with `kill <pid>` — never a pattern or a wildcard.',
      'This check only reports. It kills nothing, and it fails closed when it cannot read the process list.',
    ].join('\n')

  /** Every live pid: a pid present before the run is another run's leftover, not this run's leak. */
  static readonly pids = Effect.gen(function* () {
    const output = yield* listProcesses
    return new Set(TestLeaks.namedProcesses(output).map(named => named.pid))
  })

  /** The prefixes the harnesses use for test temporary homes, read from their sources. */
  static readonly prefixes = prefixesOf

  /**
   * The processes a snapshot names that this run leaked: a home that still exists belongs to a live test, a pid in
   * `known` predates the run, and everything else that still names a prefixed temporary home under a temporary root is a
   * leak.
   */
  static readonly scan = (options: { readonly repoRoot: string; readonly known?: ReadonlySet<number> }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const [prefixes, roots, output] = yield* Effect.all([prefixesOf(options.repoRoot), temporaryRoots, listProcesses], { concurrency: 'unbounded' })
      const homes = [
        ...new Set(
          TestLeaks.namedProcesses(output)
            .flatMap(named => TestLeaks.homesNamed(named.command))
            .filter(home => TestLeaks.isTestTemporaryHome({ home, roots, prefixes })),
        ),
      ]
      const existence = yield* Effect.forEach(
        homes,
        home =>
          fs.exists(home).pipe(
            Effect.mapError(
              error =>
                new TestLeakScanFailed({
                  message: `could not check whether the test temporary home ${home} still exists: ${error.message}`,
                  hint: 'The leak check fails closed when it cannot tell a live test home from a deleted one.',
                }),
            ),
            Effect.map(present => [home, present] as const),
          ),
        { concurrency: 16 },
      )
      const live = new Set(existence.filter(([, present]) => present).map(([home]) => home))
      const lookup: LeakLookup = { output, roots, prefixes, gone: home => !live.has(home) }
      return TestLeaks.leakedOf(options.known === undefined ? lookup : { ...lookup, known: options.known })
    })
}
