import { Effect, FileSystem, Path, PlatformError, Schedule, type Scope } from 'effect'

/**
 * A scratch machine an installer can run on: a temp PATH holding a fixture `npm` and symlinks to real npm global
 * package trees, so ownership evidence is earned rather than faked, and a fixture installer that records its exact argv
 * and rewrites the CLI's version file. Shared by the update and the update-notification tests; nothing here touches a
 * real install.
 */

/** The two CLIs this file installs as real npm global packages, and the banner each one prints. */
export const packages = {
  claude: { pkg: '@anthropic-ai/claude-code', banner: (version: string) => `${version} (Claude Code)` },
  codex: { pkg: '@openai/codex', banner: (version: string) => `codex-cli ${version}` },
} as const
export type Fake = keyof typeof packages

export interface Workspace {
  readonly root: string
  readonly bin: string
  readonly prefix: string
  /** The fixture npm on the scratch PATH: what an update must run, and nothing else. */
  readonly manager: string
  readonly env: Record<string, string>
  /** `install` lines the fixture npm appended, one per run. */
  readonly installerLog: () => Effect.Effect<ReadonlyArray<string>, PlatformError.PlatformError>
  readonly version: (provider: Fake) => Effect.Effect<string, PlatformError.PlatformError>
  readonly setVersion: (provider: Fake, version: string) => Effect.Effect<void, PlatformError.PlatformError>
  readonly waitFor: (predicate: Effect.Effect<boolean, PlatformError.PlatformError>) => Effect.Effect<void, PlatformError.PlatformError>
}

/**
 * A scratch machine: a temp PATH holding the fixture `npm` and symlinks to the CLI binaries, a real npm global prefix
 * layout (`<prefix>/lib/node_modules/<pkg>`) so ownership evidence is earned rather than faked, and a fixture installer
 * that records its exact argv and rewrites the CLI's version file. Nothing here touches a real install.
 */
export const workspace = (
  options: {
    readonly install?: ReadonlyArray<Fake>
    readonly versions?: { readonly [K in Fake]?: string }
    readonly manual?: ReadonlyArray<string>
    readonly delayMs?: number
    /** Exit 0 without changing the version: the case an exit code alone would call success. */
    readonly frozen?: boolean
  } = {},
): Effect.Effect<Workspace, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path | Scope.Scope> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-harness-update-' })
    const bin = path.join(root, 'bin')
    // The real path, because `/var/...` resolves through `/private/var/...` and every derived prefix must match it.
    const prefix = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'notre-npm-prefix-' }))
    const log = path.join(root, 'installer.log')
    const installerLock = path.join(root, 'installer.lock')
    const write = (at: string, body: string, mode = 0o755) =>
      fs.makeDirectory(path.dirname(at), { recursive: true }).pipe(Effect.andThen(fs.writeFileString(at, body)), Effect.andThen(fs.chmod(at, mode)))
    yield* fs.makeDirectory(bin, { recursive: true })
    // The unwritable-prefix test chmods the prefix: restore it before this scope removes the tree.
    yield* Effect.addFinalizer(() => fs.chmod(prefix, 0o755).pipe(Effect.catchCause(() => Effect.void)))

    const installed = options.install ?? ['claude']
    const versionFiles = new Map<Fake, string>()
    for (const provider of installed) {
      const version = options.versions?.[provider] ?? (provider === 'claude' ? '2.1.314' : '0.159.2')
      const packageDirectory = path.join(prefix, 'lib', 'node_modules', packages[provider].pkg)
      const versionFile = path.join(packageDirectory, 'version')
      versionFiles.set(provider, versionFile)
      const binary = path.join(packageDirectory, 'bin', provider)
      yield* write(versionFile, `${packages[provider].banner(version)}\n`, 0o644)
      yield* write(binary, `#!/bin/sh\nIFS= read -r version < '${versionFile}'\nprintf '%s\\n' "$version"\n`)
      // The PATH entry a person runs: a symlink into the package, which is what proves npm owns it.
      yield* fs.symlink(binary, path.join(bin, provider))
    }
    for (const name of options.manual ?? []) yield* write(path.join(bin, name), `#!/bin/sh\nprintf '1.0.0\\n'\n`)

    // One case per package: `printf` writes the banner around the version word notrecode passed as one argv element.
    const cases = installed
      .map(provider => {
        const marker = '@VERSION@'
        const banner = packages[provider].banner(marker)
        const before = banner.slice(0, banner.indexOf(marker))
        const after = banner.slice(banner.indexOf(marker) + marker.length)
        return `  '${packages[provider].pkg}@'*) printf '%s${after}\\n' '${before}'"\${4##*@}" > '${versionFiles.get(provider) ?? ''}' ;;`
      })
      .join('\n')
    const delay = options.delayMs === undefined ? '' : `/bin/sleep ${(options.delayMs / 1000).toFixed(3)}\n`
    const manager = path.join(bin, 'npm')
    yield* write(
      manager,
      `#!/bin/sh
printf '%s\\n' "$*" >> '${log}'
[ "$1" = 'install' ] && [ "$2" = '--global' ] && [ "$3" = '--ignore-scripts' ] || { printf 'unexpected argv: %s\\n' "$*" >&2; exit 64; }
mkdir '${installerLock}' 2>/dev/null || { printf 'another installer is running\\n' >&2; exit 65; }
trap 'rmdir "${installerLock}" 2>/dev/null' EXIT
${delay}${options.frozen === true ? '' : `case "$4" in\n${cases}\n  *) printf 'unknown package: %s\\n' "$4" >&2; exit 66 ;;\nesac\n`}exit 0
`,
    )

    return {
      root,
      bin,
      prefix,
      manager,
      env: { HOME: root, PATH: `${bin}:/usr/bin:/bin`, TMPDIR: root },
      installerLog: () =>
        fs.readFileString(log).pipe(
          Effect.map(text =>
            text
              .split('\n')
              .map(line => line.trim())
              .filter(line => line.length > 0),
          ),
          Effect.catchIf(
            error => error.reason._tag === 'NotFound',
            () => Effect.succeed<ReadonlyArray<string>>([]),
          ),
        ),
      version: (provider: Fake) => fs.readFileString(versionFiles.get(provider) ?? '').pipe(Effect.map(text => text.trim())),
      setVersion: (provider: Fake, version: string) => fs.writeFileString(versionFiles.get(provider) ?? '', `${packages[provider].banner(version)}\n`),
      waitFor: predicate =>
        predicate.pipe(
          Effect.repeat({ while: ready => !ready, schedule: Schedule.spaced('10 millis') }),
          Effect.timeoutOption('10 seconds'),
          Effect.flatMap(ready => (ready._tag === 'Some' ? Effect.void : Effect.die(new Error('a fixture signal never arrived')))),
        ),
    } satisfies Workspace
  })
