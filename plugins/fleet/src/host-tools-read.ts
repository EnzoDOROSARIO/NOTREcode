import type { HostShape } from '@notrecode/host'
import { findOnPath } from '@notrecode/runtime-contracts/which'
import { ToolchainFix } from '@notrecode/toolchain/fix'
import { ToolInstaller } from '@notrecode/toolchain/installer'
import { Toolchain, type ToolRequirement } from '@notrecode/toolchain/toolchain'
import { Clock, ConfigProvider, Effect, FileSystem, Option, Path } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import type { HostToolsAnswer, ToolReading } from './contracts.ts'
import { HostTools } from './host-tools.ts'

/** Where a machine keeps what this reads. Derived from its environment; a test names its own. */
export interface HostToolPlaces {
  /** The `PATH` its tools are looked up on. */
  readonly searchPath: string
  /** The queue of test runs sent over ssh: one folder per run with its `state`. */
  readonly testRuns: string
  /** The landing gate's lock folder, holding the gate's `pid`, and the folder with one file per live gate shard, named by its pid. */
  readonly gateLock: string
  readonly gateShards: string
  /** Where Playwright keeps the browsers it downloads, on Linux and on a Mac. */
  readonly browsers: ReadonlyArray<string>
}

/** The folders `tooling/test-remote/host.sh` and the landing gate look in, in their order. */
const systemDirectories = (home: string) => [
  `${home}/.nix-profile/bin`,
  '/run/current-system/sw/bin',
  '/usr/local/bin',
  '/usr/bin',
  '/bin',
  '/usr/sbin',
  '/sbin',
]

/**
 * `first` says whose lookup counts. On a fleet machine it is the test runs' own (`system`), so a worker started with a
 * short `PATH` does not call an installed tool missing; on this machine it is its own `PATH`, which work is sent with.
 */
const places = (env: Readonly<Record<string, string | undefined>>, first: 'system' | 'own'): HostToolPlaces => {
  const home = env['HOME'] ?? ''
  const own = (env['PATH'] ?? '').split(':').filter(directory => directory !== '')
  const system = systemDirectories(home)
  const cache = env['XDG_CACHE_HOME'] ?? `${home}/.cache`
  const chosen = env['PLAYWRIGHT_BROWSERS_PATH']
  return {
    searchPath: [...new Set(first === 'system' ? [...system, ...own] : [...own, ...system])].join(':'),
    testRuns: `${cache}/notrecode/test-remote/detached/runs`,
    // The same two folders tooling/test-remote/host.sh:61-63 reads: a gate running on the test host must not change what this reads.
    gateLock: env['NOTRECODE_TEST_DETACHED_GATE_LOCK'] ?? '/tmp/land-git.lock',
    gateShards: env['NOTRECODE_TEST_DETACHED_GATE_SHARDS'] ?? '/tmp/land-shard-gates',
    browsers: chosen === undefined || chosen === '' || chosen === '0' ? [`${cache}/ms-playwright`, `${home}/Library/Caches/ms-playwright`] : [chosen],
  }
}

/** A run whose `state` says running for longer than any run may take was left by a queue that died, and holds nothing. */
const forgottenRunMs = 6 * 60 * 60_000

/** What has this machine now. A landing goes first, because a test run beside it is the smaller reason. */
const busyWith = Effect.fn('fleet host tools busy')(function* (input: { readonly host: Pick<HostShape, 'isAlive'>; readonly places: HostToolPlaces }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const entries = (directory: string) => fs.readDirectory(directory).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
  const lives = (text: string) => {
    const pid = Number(text.trim())
    return Number.isSafeInteger(pid) && pid > 1 ? input.host.isAlive(pid) : Effect.succeed(false)
  }
  const gate = yield* fs.readFileString(path.join(input.places.gateLock, 'pid')).pipe(Effect.orElseSucceed(() => ''))
  if (yield* lives(gate)) return 'landing' as const
  for (const shard of yield* entries(input.places.gateShards)) if (yield* lives(shard)) return 'landing' as const

  const now = yield* Clock.currentTimeMillis
  const running = (run: string) =>
    Effect.gen(function* () {
      const directory = path.join(input.places.testRuns, run)
      const state = yield* Effect.option(fs.readFileString(path.join(directory, 'state')))
      // Between being taken from the queue and its first word a run has `taken` and no state.
      const file = Option.isNone(state) ? 'taken' : state.value.trim() === 'running' ? 'state' : undefined
      if (file === undefined) return false
      const since = yield* Effect.option(fs.stat(path.join(directory, file)))

      return Option.isSome(since) && Option.match(since.value.mtime, { onNone: () => true, onSome: at => now - at.getTime() < forgottenRunMs })
    })
  const runs = yield* Effect.forEach(yield* entries(input.places.testRuns), running, { concurrency: 16 })

  return runs.includes(true) ? ('tests' as const) : null
})

/** The newest Chromium build in the folders Playwright downloads to: missing only when they were read and hold none. */
const readBrowser = Effect.fn('fleet host tools browser')(function* (directories: ReadonlyArray<string>) {
  const fs = yield* FileSystem.FileSystem
  const lists = yield* Effect.forEach(directories, directory =>
    fs.readDirectory(directory).pipe(
      Effect.map((names): ReadonlyArray<string> | null => names),
      Effect.catch(error => Effect.succeed(error.reason._tag === 'NotFound' ? [] : null)),
    ),
  )
  const builds = lists.flatMap(names => (names ?? []).flatMap(name => /^chromium-(\d+)$/u.exec(name)?.[1] ?? [])).map(Number)
  if (builds.length > 0) return { tool: 'chromium', state: 'installed', version: String(Math.max(...builds)) } satisfies ToolReading

  return { tool: 'chromium', state: lists.includes(null) ? 'unreadable' : 'missing', version: null } satisfies ToolReading
})

/** The tools of the catalog nothing compares by version: being on `PATH` is all that is asked. */
const presenceOnly = HostTools.catalog.filter(tool => tool.minimum === null && tool.against === 'none')

/**
 * What this machine answers about its tools, through the probe `notre doctor` uses. Runs `--version` of each tool and asks
 * the package managers it has who installed a tool that needs raising; changes nothing.
 */
const read = Effect.fn('fleet host tools read')(function* (input: {
  readonly host: Pick<HostShape, 'isAlive'>
  readonly places: HostToolPlaces
  /** What the machine that sends the work has: a step raises a tool to at least that. */
  readonly here: ReadonlyArray<{ readonly tool: string; readonly version: string }>
}) {
  const busy = yield* busyWith(input)
  if (busy !== null) return { busy, tools: [], steps: [] } satisfies HostToolsAnswer
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const inherited = yield* ChildProcessSpawner.ChildProcessSpawner
  const environment = { PATH: input.places.searchPath }
  const spawner = ChildProcessSpawner.make(command =>
    inherited.spawn(
      ChildProcess.isStandardCommand(command)
        ? ChildProcess.make(command.command, command.args, { ...command.options, env: { ...command.options.env, ...environment }, extendEnv: true })
        : command,
    ),
  )

  return yield* Effect.gen(function* () {
    const [rows, present, browser] = yield* Effect.all(
      [
        Toolchain.probe({ spawner, requirements: Toolchain.requirements }),
        Effect.forEach(presenceOnly, ({ tool }) =>
          Effect.map(findOnPath({ fs, path })(tool), (found): ToolReading => ({ tool, state: Option.isSome(found) ? 'installed' : 'missing', version: null })),
        ),
        readBrowser(input.places.browsers),
      ],
      { concurrency: 3 },
    )
    const raised = rows.flatMap(row => {
      const here = input.here.find(each => each.tool === row.tool)?.version
      const wanted: ToolRequirement = {
        ...row,
        required: true,
        minimum: here !== undefined && Toolchain.compareVersions(here, row.minimum) > 0 ? here : row.minimum,
      }
      const behind = row.state === 'missing' || (row.version !== null && Toolchain.compareVersions(row.version, wanted.minimum) < 0)
      return behind ? [{ ...row, ...wanted }] : []
    })
    const managers = raised.length === 0 ? [] : yield* ToolchainFix.managers({ spawner })
    const steps = yield* Effect.forEach(raised, row =>
      Effect.gen(function* () {
        const installer = yield* ToolInstaller.detect({ spawner, tool: row.tool, installed: row.state === 'installed', managers })
        const plan = ToolchainFix.plan({ row, managers, installer })
        const step = Option.flatMap(plan, found => Option.fromUndefinedOr(found.steps.find(each => each.manager === found.choice.manager)))

        return Option.toArray(Option.map(step, each => ({ tool: row.tool, command: `${each.needsRoot ? 'sudo ' : ''}${each.command.join(' ')}` })))
      }),
    )

    return {
      busy: null,
      tools: [...rows.map(({ tool, state, version }) => ({ tool, state, version })), ...present, browser],
      steps: steps.flat(),
    } satisfies HostToolsAnswer
  }).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: environment }))))
})

export const HostToolsRead = { places, read }
