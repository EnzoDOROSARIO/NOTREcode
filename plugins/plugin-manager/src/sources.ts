import { PluginManifest } from '@maocode/runtime'
import { Duration, Effect, FileSystem, Option, Path, type PlatformError, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import type { PluginOperationFailed, PluginSource, Resolved } from './contracts.ts'
import { Store } from './store.ts'

const decoder = new TextDecoder()

const collect = (stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>) =>
  Stream.runFold(
    stream,
    () => '',
    (text, chunk) => text + decoder.decode(chunk),
  )

/** Runs a program (never a shell) and returns its trimmed stdout; a nonzero exit fails with stderr and `hint`. */
const runCommand = (options: {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd: string
  readonly hint: string
  readonly timeout?: Duration.Input
}) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const result = yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make(options.command, options.args, { cwd: options.cwd, extendEnv: true, stdin: 'ignore', forceKillAfter: '1 second' }),
        )
        return yield* Effect.all([handle.exitCode, collect(handle.stdout), collect(handle.stderr)], { concurrency: 'unbounded' })
      }),
    ).pipe(
      Effect.mapError(error => Store.failed(`${options.command} could not run: ${error.message}`, options.hint)),
      Effect.timeoutOption(options.timeout ?? '2 minutes'),
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(Store.failed(`${options.command} ${options.args[0] ?? ''} did not finish in time`, options.hint)),
          onSome: Effect.succeed,
        }),
      ),
    )
    const [exitCode, stdout, stderr] = result
    if (Number(exitCode) !== 0)
      return yield* Store.failed(`${options.command} ${options.args.join(' ')} exited with ${exitCode}: ${stderr.trim() || stdout.trim()}`, options.hint)
    return stdout.trim()
  }).pipe(Effect.withSpan(`${options.command} run`, { attributes: { subcommand: options.args[0] ?? '' } }))

const gitHint = 'Check the URL and ref (`git ls-remote <url>`), that git is installed, and your access to the repository.'
const npmHint = 'Check the package name and version (`npm view <spec> version`), that npm is installed, and the registry you are logged in to.'

/** The bare word an install takes as a plugin id, when no directory, git URL or npm package answered. */
const installedId = /^[a-z0-9][a-z0-9-]*$/u

/** An npm package as a person types it: `name`, `@scope/name`, either with `@range`. */
const npmName = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*(?:@[^\s/]+)?$/u

/** A packed package anywhere on the web (a release asset, an R2 or S3 object): `npm pack` reads the URL itself. */
const tarballUrl = /^https?:\/\/[^\s#?]+\.(?:tgz|tar\.gz)(?:[?#]\S*)?$/u

/**
 * Parses what a person types: `npm:<spec>`, a tarball URL, a git URL (`git+…`, `github:owner/repo`, `git@…`, `….git`,
 * `file://…` pointing at a repository) with `#ref`, a local directory (relative to `cwd`), or a bare npm name (`name`,
 * `@scope/name`, `name@range`). A bare word that names an already-installed plugin id is refused with what acts on that
 * installation (`installedHint`), so `mao plugins add backlog` never fetches an npm package of that name; anything else is
 * refused with the forms an install takes.
 */
const parseSource = (options: {
  readonly source: string
  readonly path?: string | undefined
  readonly cwd: string
  /** Asked only after npm, git and the directory check, and only for a bare id with no subpath. */
  readonly installedHint?: ((id: string) => Effect.Effect<boolean, PluginOperationFailed, FileSystem.FileSystem>) | undefined
}) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const fs = yield* FileSystem.FileSystem
    const text = options.source.trim()
    const noSubpath = options.path === undefined || options.path === ''
    const subpath = noSubpath ? {} : { path: options.path }
    if (text.startsWith('npm:')) return { _tag: 'Npm', spec: text.slice(4) } satisfies PluginSource
    if (tarballUrl.test(text)) return { _tag: 'Npm', spec: text } satisfies PluginSource
    const [base = '', ref] = text.split('#')
    const withRef = ref === undefined || ref === '' ? {} : { ref }
    if (base.startsWith('github:')) return { _tag: 'Git', url: `https://github.com/${base.slice(7)}.git`, ...withRef, ...subpath } satisfies PluginSource
    if (base.startsWith('git+')) return { _tag: 'Git', url: base.slice(4), ...withRef, ...subpath } satisfies PluginSource
    if (base.startsWith('git@') || base.endsWith('.git') || /^https?:\/\//u.test(base))
      return { _tag: 'Git', url: base, ...withRef, ...subpath } satisfies PluginSource
    const directory = path.resolve(options.cwd, base.startsWith('file://') ? base.slice(7) : base)
    if (yield* fs.exists(path.join(directory, '.git'))) return { _tag: 'Git', url: directory, ...withRef, ...subpath } satisfies PluginSource
    if (yield* fs.exists(directory))
      return { _tag: 'Local', path: options.path === undefined ? directory : path.join(directory, options.path) } satisfies PluginSource
    const hint = options.installedHint
    if (noSubpath && installedId.test(text) && hint !== undefined && (yield* hint(text)))
      return yield* Store.failed(
        `${text} is already installed`,
        `Run mao plugins onboarding ${text} to see its setup, or mao plugins update ${text} to update it.`,
      )
    if (noSubpath && npmName.test(text)) return { _tag: 'Npm', spec: text } satisfies PluginSource
    return yield* Store.failed(
      `${text} is neither a directory, a git URL nor an npm package`,
      'Pass a local directory (./plugin), a git URL (github:owner/repo#tag, git+https://…, …/repo.git), a tarball URL (https://…/plugin.tgz) or an npm package (name, @scope/name).',
    )
  })

const describeSource = (source: PluginSource): string => {
  switch (source._tag) {
    case 'Local':
      return source.path
    case 'Git':
      return `${source.url}${source.ref === undefined ? '' : `#${source.ref}`}${source.path === undefined ? '' : ` (${source.path})`}`
    case 'Npm':
      return tarballUrl.test(source.spec) ? source.spec : `npm:${source.spec}`
    case 'Standard':
      return `maocode:standard (${source.package})`
  }
}

/**
 * Fetches a source into `stage` and returns the directory that holds the plugin, plus what the source resolved to.
 * `pin` (from a lockfile) fetches that exact commit or version instead of following the ref or range.
 */
const fetchSource = (options: { readonly source: PluginSource; readonly stage: string; readonly pin?: Resolved | undefined }) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const fs = yield* FileSystem.FileSystem
    const source = options.source
    switch (source._tag) {
      case 'Local': {
        if (!(yield* fs.exists(source.path)))
          return yield* Store.failed(`${source.path} does not exist`, 'Pass an existing directory, or install from git or npm.')
        return { root: source.path, resolved: {} satisfies Resolved }
      }
      case 'Git': {
        const checkout = path.join(options.stage, 'git')
        yield* runCommand({ command: 'git', args: ['clone', '--quiet', source.url, checkout], cwd: options.stage, hint: gitHint })
        const target = options.pin?.commit ?? source.ref
        if (target !== undefined) yield* runCommand({ command: 'git', args: ['checkout', '--quiet', '--detach', target], cwd: checkout, hint: gitHint })
        const commit = yield* runCommand({ command: 'git', args: ['rev-parse', 'HEAD'], cwd: checkout, hint: gitHint })
        return { root: source.path === undefined ? checkout : path.join(checkout, source.path), resolved: { commit } satisfies Resolved }
      }
      case 'Npm': {
        // A tarball URL is its own pin: the lock's integrity proves the bytes did not change.
        const spec = options.pin?.version === undefined || tarballUrl.test(source.spec) ? source.spec : `${packageName(source.spec)}@${options.pin.version}`
        const packed = yield* runCommand({
          command: 'npm',
          args: ['pack', spec, '--json', '--pack-destination', options.stage],
          cwd: options.stage,
          hint: npmHint,
        })
        const decoded = yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(Schema.Array(Schema.Struct({ filename: Schema.String, version: Schema.String }))),
        )(packed).pipe(Effect.mapError(() => Store.failed(`npm pack printed an unexpected result for ${spec}`, npmHint)))
        const first = decoded[0]
        if (first === undefined) return yield* Store.failed(`npm pack produced nothing for ${spec}`, npmHint)
        const unpacked = path.join(options.stage, 'npm')
        yield* fs.makeDirectory(unpacked, { recursive: true })
        yield* runCommand({
          command: 'tar',
          args: ['-xzf', path.join(options.stage, first.filename), '-C', unpacked],
          cwd: options.stage,
          hint: 'Check that tar is installed.',
        })
        return { root: path.join(unpacked, 'package'), resolved: { version: first.version } satisfies Resolved }
      }
      case 'Standard':
        return yield* Store.failed(
          `${source.package} comes from the standard pack, which is installed together with the mao binary`,
          'Reinstall maocode with its installer (install.sh), which installs the binary and its standard pack as one pair.',
        )
    }
  })

/** `@scope/name@range` → `@scope/name`. */
const packageName = (spec: string) => {
  const at = spec.lastIndexOf('@')
  return at > 0 ? spec.slice(0, at) : spec
}

const PackageJson = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  version: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  maocode: Schema.optionalKey(Schema.Json),
})

const decodeManifest = (value: unknown, file: string) =>
  Schema.decodeUnknownEffect(PluginManifest)(value, { onExcessProperty: 'error', errors: 'all' }).pipe(
    Effect.mapError(error =>
      Store.failed(`${file} is not a valid plugin manifest: ${error.message}`, 'Fix the reported keys; the plugin-manager README documents the manifest.'),
    ),
  )

/** `maocode.plugin.json`, else the `maocode` field of `package.json` (name, version and description fill the gaps). */
const readManifest = (root: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const fs = yield* FileSystem.FileSystem
    const file = path.join(root, 'maocode.plugin.json')
    const own = yield* Store.readJsonObject(file)
    const manifest = Option.isSome(own)
      ? yield* decodeManifest(own.value, file)
      : yield* Effect.gen(function* () {
          const packageFile = path.join(root, 'package.json')
          const raw = yield* Store.readJsonObject(packageFile)
          if (Option.isNone(raw) || raw.value['maocode'] === undefined)
            return yield* Store.failed(
              `${root} holds no plugin manifest`,
              'Add a maocode.plugin.json ({ "id", "entry", … }) or a "maocode" field to package.json; see the plugin-manager README.',
            )
          const pkg = yield* Schema.decodeUnknownEffect(PackageJson)(raw.value).pipe(
            Effect.mapError(error => Store.failed(`${packageFile}: ${error.message}`, 'Fix package.json.')),
          )
          const fields = Schema.is(Schema.Record(Schema.String, Schema.Json))(pkg.maocode) ? pkg.maocode : {}
          // package.json fills the gaps the `maocode` field leaves; the field itself wins.
          const gaps: Record<string, Schema.Json> = {}
          if (pkg.version !== undefined) gaps['version'] = pkg.version
          if (pkg.description !== undefined) gaps['description'] = pkg.description
          return yield* decodeManifest({ ...gaps, ...fields }, packageFile)
        })
    if (manifest.entry === undefined)
      return yield* Store.failed(`the manifest of ${manifest.id} names no entry`, 'Set "entry" to the plugin module (its default export is definePlugin(...)).')
    if (!(yield* fs.exists(path.join(root, manifest.entry))))
      return yield* Store.failed(
        `the entry ${manifest.entry} of ${manifest.id} does not exist`,
        'Fix "entry" in the manifest; it is relative to the manifest file.',
      )
    return { ...manifest, entry: manifest.entry }
  })

/** Where plugins come from: parse what a person types, fetch it (directory, git, npm) and read its manifest. */
export class Sources {
  static readonly runCommand = runCommand
  static readonly parseSource = parseSource
  static readonly describeSource = describeSource
  static readonly fetchSource = fetchSource
  static readonly readManifest = readManifest
}
