import { boundedOutput } from '@notrecode/kernel/bounded-output'
import { findOnPath } from '@notrecode/runtime-contracts/which'
import { Duration, Effect, FileSystem, Option, Path } from 'effect'
import { ChildProcess, type ChildProcessSpawner } from 'effect/process'
import type { PackageManagerName } from './contracts.ts'

type PackageManager = typeof PackageManagerName.Type

/** The process service as `Effect.serviceOption` hands it out: the shape, not the class that names it. */
type ProcessSpawner = ChildProcessSpawner.ChildProcessSpawner['Service']

/**
 * Who put a tool on this machine, as far as its executable says: the manager whose step raises the binary `PATH` runs,
 * where another manager's step would install a second copy that may stand behind the old one.
 */
export interface Installer {
  /** The manager that installed it; null when nothing says, which leaves the choice to the fixed preference order. */
  readonly manager: PackageManager | null
  /** The executable `PATH` resolves, links followed; null when the tool is not on `PATH`. */
  readonly path: string | null
  /** What said so, in the user's words: the path that names the manager, or the owner query that claimed the file. */
  readonly evidence: string
}

/** One directory shape that names its manager, matched against the resolved path with `/` separators. */
interface PathRule {
  readonly marker: RegExp
  readonly manager: PackageManager | null
  readonly says: (shown: string) => string
}

/** The two nix paths a person's own profile links from: `nix profile`, home-manager and nix-darwin. */
const nixProfile = /\/\.nix-profile\/|\/nix\/var\/nix\/profiles\/|\/etc\/profiles\/per-user\/|\/run\/current-system\//u

/**
 * The directory shapes each manager installs into, in the order that decides: corepack's shims live inside a Node
 * install, an npm global lives inside fnm's, and nixpkgs and Homebrew package pnpm as an npm tree inside their own.
 */
const pathRules: ReadonlyArray<PathRule> = [
  { marker: /\/corepack\//u, manager: 'corepack', says: shown => `${shown} is a corepack shim` },
  { marker: /\/\.volta\//u, manager: 'volta', says: shown => `${shown} resolves into volta's tools` },
  { marker: /\/nix\/store\//u, manager: 'nix', says: shown => `${shown} resolves into the nix store` },
  { marker: /\/Cellar\//u, manager: 'brew', says: shown => `${shown} resolves into Homebrew's Cellar` },
  { marker: /\/lib\/node_modules\//u, manager: null, says: shown => `${shown} is an npm global install, which no package manager here raises` },
  { marker: /\/fnm\/node-versions\/|\/fnm_multishells\//u, manager: 'fnm', says: shown => `${shown} resolves into an fnm Node install` },
  { marker: /\/\.cargo\/bin\//u, manager: 'cargo', says: shown => `${shown} is a cargo install` },
]

/** The system package managers that can say which package owns a file, and the query each answers with exit 0. */
const ownerQueries: ReadonlyArray<{ readonly manager: PackageManager; readonly command: (file: string) => readonly [string, ...Array<string>] }> = [
  { manager: 'apt-get', command: file => ['dpkg', '-S', file] },
  { manager: 'pacman', command: file => ['pacman', '-Qo', file] },
  { manager: 'dnf', command: file => ['rpm', '-qf', file] },
]

/** An owner query that does not answer within this long is not claiming the file. */
const queryTimeout = Duration.seconds(5)

const slashes = (file: string) => file.replaceAll('\\', '/')

/** `PATH`'s entry and where its links lead, once when they are the same file. */
const shownOf = (onPath: string, real: string) => (onPath === real ? onPath : `${onPath} → ${real}`)

/** The first line an owner query printed, `git: /usr/bin/git`, so the evidence quotes the manager's own answer. */
const firstLine = (text: string) =>
  text
    .split('\n')
    .find(line => line.trim().length > 0)
    ?.trim() ?? ''

const runQuery = Effect.fn('toolchain owner query')(function* (deps: {
  readonly spawner: ProcessSpawner
  readonly command: readonly [string, ...Array<string>]
}) {
  const [executable, ...args] = deps.command
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* deps.spawner.spawn(ChildProcess.make(executable, args, { stdin: 'ignore', forceKillAfter: '1 second' }))
      const out = boundedOutput({ maxBytes: 4096 })
      const [exitCode, stdout] = yield* Effect.all([handle.exitCode, out.capture(handle.stdout), boundedOutput({ maxBytes: 4096 }).capture(handle.stderr)], {
        concurrency: 'unbounded',
      })

      return { exitCode: Number(exitCode), stdout }
    }),
  ).pipe(
    Effect.timeoutOption(queryTimeout),
    Effect.map(Option.filter(outcome => outcome.exitCode === 0)),
    Effect.orElseSucceed(() => Option.none()),
  )
})

/**
 * Which package manager installed a tool on this host, from the executable `PATH` resolves: the store or install tree
 * its real path lies in, then the system manager's own owner query (`dpkg -S`, `pacman -Qo`, `rpm -qf`) for a file in
 * the system tree, asked only of the managers this host has. Unknown is an answer, never a guess.
 */
export class ToolInstaller {
  /** The manager a resolved executable's path names, or none when its directories say nothing. */
  static readonly fromPath = (deps: { readonly onPath: string; readonly real: string }): Option.Option<Installer> => {
    const shown = shownOf(deps.onPath, deps.real)
    const either = `${slashes(deps.onPath)}\n${slashes(deps.real)}`
    const rule = pathRules.find(each => each.marker.test(either))
    if (rule === undefined) return Option.none()
    const evidence = rule.manager === 'nix' && nixProfile.test(slashes(deps.onPath)) ? `${shown} is a nix profile link into the nix store` : rule.says(shown)
    return Option.some({ manager: rule.manager, path: deps.real, evidence })
  }

  static readonly detect = Effect.fn('toolchain detect installer')(function* (deps: {
    readonly spawner: ProcessSpawner
    readonly tool: string
    /** The tool answered `--version`, so a lookup that misses it is this process's `PATH` and not an absent tool. */
    readonly installed: boolean
    readonly managers: ReadonlyArray<PackageManager>
  }) {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const found = yield* findOnPath({ fs, path })(deps.tool)
    if (Option.isNone(found))
      return {
        manager: null,
        path: null,
        evidence: deps.installed
          ? `the ${deps.tool} that answered --version is on no PATH entry this process reads`
          : `${deps.tool} is not on PATH, so no package manager installed it here`,
      } satisfies Installer
    const onPath = found.value
    const real = yield* fs.realPath(onPath).pipe(Effect.orElseSucceed(() => onPath))
    const byPath = ToolInstaller.fromPath({ onPath, real })
    if (Option.isSome(byPath)) return byPath.value
    for (const query of ownerQueries.filter(each => deps.managers.includes(each.manager))) {
      const command = query.command(real)
      const claimed = yield* runQuery({ spawner: deps.spawner, command })
      if (Option.isSome(claimed))
        return { manager: query.manager, path: real, evidence: `\`${command.join(' ')}\` answers \`${firstLine(claimed.value.stdout)}\`` } satisfies Installer
    }

    return { manager: null, path: real, evidence: `no package manager claims ${shownOf(onPath, real)}` } satisfies Installer
  })
}
