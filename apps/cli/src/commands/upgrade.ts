import { Host } from '@maocode/host'
import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import { cliErrors } from '../errors.ts'
import { LkgData } from '../lkg/data.ts'
import { compareVersions, detectInstallation } from '../lkg/install-kind.ts'
import { capture } from '../lkg/process.ts'
import { Checkout } from '../lkg/source.ts'
import { LkgStore, type MigrationRef } from '../lkg/store.ts'
import { Output, render } from '../output.ts'
import { lkg } from './lkg.ts'

const Version = /^mao (\S+)/mu

const named = (rows: ReadonlyArray<MigrationRef>) => rows.map(row => `${row.plugin}/${row.id}`)

/** The Node running this command; a Bun-compiled `mao` runs the candidate bundle with `node` from PATH. */
const nodePath = Effect.map(Effect.service(Host), host => ('Bun' in globalThis ? 'node' : host.execPath))

/** What this `mao` is and how it is updated. Reads only paths; spawns nothing. */
const installation = Effect.gen(function* () {
  const host = yield* Host
  const path = yield* Path.Path
  const here = yield* path.fromFileUrl(new URL('.', import.meta.url)).pipe(Effect.option)
  // The checkout the running code lives in, not the working directory's: a global install run inside a checkout is still npm.
  const checkout = Option.isSome(here) ? yield* Checkout.find(here) : Option.none<string>()
  return detectInstallation({ script: host.script, execPath: host.execPath, moduleUrl: import.meta.url, checkout: Option.getOrUndefined(checkout) })
})

/**
 * Runs a built candidate on an empty home to learn its version and the migrations it applies, then compares them with
 * this installation's data: `pending` are applied at its first start, `unknown` are in the data but not in the build
 * (forward-only migrations: the build is older than the data).
 */
const previewCandidate = (options: { readonly dist: string; readonly node: string; readonly workdir: string; readonly home: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const fresh = path.join(options.workdir, 'preview-home')
    yield* fs.makeDirectory(fresh, { recursive: true })
    const env = { MAOCODE_HOME: fresh, MAOCODE_PROJECT: options.workdir, MAOCODE_LKG_ID: '', MAOCODE_LKG_ROOT: '', NO_COLOR: '1' }
    const entry = path.join(options.dist, 'mao.mjs')
    const booted = yield* capture({ command: options.node, args: [entry, '--version'], cwd: options.workdir, env, timeout: '60 seconds' })
    const candidate = Version.exec(booted.stdout)?.[1]
    if (booted.exitCode !== 0 || candidate === undefined)
      return yield* cliErrors.failure(
        `the new build does not start: ${booted.stderr.trim().split('\n').at(-1) ?? `exit ${booted.exitCode}`}`,
        'Fix the build (`node apps/cli/build.ts` in the checkout) and run `mao upgrade` again; nothing changed.',
        'not_applied',
      )
    const opened = yield* capture({ command: options.node, args: [entry, 'plugins', 'list', '--json'], cwd: options.workdir, env, timeout: '60 seconds' })
    const known = opened.exitCode === 0 ? yield* LkgData.readMigrations(path.join(fresh, 'data', 'maocode.sqlite')) : []
    const database = yield* LkgData.liveDatabase(options.home)
    const data = yield* LkgData.readMigrations(database)
    const applied = new Set(named(data))
    return {
      version: candidate,
      database,
      pending: known.filter(row => !applied.has(`${row.plugin}/${row.id}`)),
      unknown: LkgData.migrationsNewerThan({ data, known }),
    }
  })

const Mode = Schema.Literals(['check', 'apply'])

/**
 * `mao upgrade [--check]`. Names the install kind and the command that fetches new code. With a checkout (or `--from`
 * a built dist) it builds the candidate, previews the migrations it will apply, refuses a downgrade (an older version, or
 * data it does not know), and promotes it through the LKG gate; `--check` stops after the preview and changes nothing.
 */
const upgrade = (options: {
  /** The running CLI's version (`mao --version`). */
  readonly version: string
  readonly mode: typeof Mode.Type
  readonly from: Option.Option<string>
  readonly source: Option.Option<string>
  readonly binaries: boolean
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const out = yield* Output
    const install = yield* installation
    const paths = yield* LkgStore.paths()
    const version = options.version
    const header = [
      `installed  ${install.kind} · ${install.evidence} · mao ${version}`,
      ...(install.update.length > 0 ? [`update     ${install.update.join('\n           ')}`] : []),
    ]
    const print = (lines: ReadonlyArray<string>, sink: (text: string) => Effect.Effect<void> = out.line) =>
      Effect.forEach(lines, line => sink(line), { discard: true })
    const checkout = Option.isSome(options.source)
      ? yield* Checkout.find(options.source)
      : install.kind === 'source'
        ? Option.some(install.evidence)
        : Option.none<string>()
    if (Option.isNone(options.from) && Option.isNone(checkout))
      return yield* render(
        { installation: install, current: version, candidate: null, applied: false },
        print([...header, 'next       run the update command above; `mao upgrade --from <dist>` previews and promotes a build you already have']),
      )

    yield* fs.makeDirectory(paths.staging, { recursive: true })
    const workdir = yield* fs.makeTempDirectoryScoped({ directory: paths.staging, prefix: 'upgrade-' })
    const node = yield* nodePath
    const dist = Option.isSome(options.from) ? path.resolve(options.from.value) : path.join(workdir, 'dist')
    if (Option.isNone(options.from) && Option.isSome(checkout)) {
      yield* out.status(`building ${checkout.value} …`)
      // A check only needs the bundle; the binaries come with the build that is promoted.
      const built = yield* Checkout.build({ checkout: checkout.value, node, dist, binaries: options.mode === 'apply' && options.binaries })
      if (built.exitCode !== 0 || !(yield* fs.exists(path.join(dist, 'mao.mjs'))))
        return yield* cliErrors.failure(
          `the build failed (exit ${built.exitCode}): ${built.stderr.trim().split('\n').slice(-3).join(' · ')}`,
          `Fix it and run \`node apps/cli/build.ts\` in ${checkout.value} until it passes, then \`mao upgrade\` again.`,
        )
    }
    const preview = yield* previewCandidate({ dist, node, workdir, home: paths.home })
    const older = compareVersions(preview.version, version) < 0
    const downgrade = older || preview.unknown.length > 0
    const report = {
      installation: install,
      current: version,
      candidate: { version: preview.version, dist, pending: preview.pending, unknown: preview.unknown },
      downgrade,
      applied: false,
    }
    const previewLines = [
      ...header,
      `candidate  mao ${preview.version} · ${dist}`,
      preview.pending.length === 0
        ? `migrations none pending for ${preview.database}`
        : `migrations ${preview.pending.length} pending (each applied when its plugin first runs): ${named(preview.pending).join(', ')}`,
      ...(downgrade
        ? [
            `downgrade  ${older ? `mao ${preview.version} is older than the running ${version}` : `the data has migrations this build does not know: ${named(preview.unknown).join(', ')}`}`,
          ]
        : []),
    ]
    if (options.mode === 'check')
      return yield* render(
        report,
        print([...previewLines, downgrade ? 'next       `mao upgrade` would refuse it' : 'next       `mao upgrade` gates and promotes it']),
      )
    // The preview goes to stderr: stdout is the promotion's result (JSON with --json).
    yield* print(previewLines, out.status)
    if (downgrade) {
      return yield* cliErrors.failure(
        older
          ? `refusing a downgrade to mao ${preview.version} (running ${version})`
          : `refusing a build older than the data: ${named(preview.unknown).join(', ')}`,
        'Migrations are forward-only. Build a newer revision; to go back on purpose, `mao lkg rollback <id> --force` points the launcher at a stored build.',
        'not_applied',
      )
    }
    return yield* lkg.promote({ from: Option.some(dist), source: checkout, binaries: options.binaries, tests: [] })
  }).pipe(Effect.scoped)

export const upgradeCommand = { upgrade, installation }
