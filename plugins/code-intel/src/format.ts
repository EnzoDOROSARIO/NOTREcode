import { type ChildProcessSpawner, ChildProcess } from 'effect/process'
import { Duration, Effect, FileSystem, Option, Path, Ref, Stream } from 'effect'
import type { FormatterSpec } from './contracts.ts'
import { WorkspacePaths } from './workspace.ts'

/** A formatter after settings and detection, with `$FILE` still a placeholder. */
export interface ResolvedFormatter {
  readonly name: string
  readonly extensions: ReadonlyArray<string>
  readonly command: ReadonlyArray<string>
  readonly environment: Readonly<Record<string, string>> | undefined
}

export interface FormatterDetection {
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  readonly root: string
  readonly file: string
}

export interface FormatOutcome {
  readonly formatted: boolean
  /** The first formatter that failed, with its exit code and stderr tail. */
  readonly error: string | undefined
}

const jsExtensions: ReadonlyArray<string> = [
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.html',
  '.htm',
  '.css',
  '.scss',
  '.sass',
  '.less',
  '.vue',
  '.svelte',
  '.json',
  '.jsonc',
  '.yaml',
  '.yml',
  '.toml',
  '.xml',
  '.md',
  '.mdx',
  '.graphql',
  '.gql',
]

const manifestLimitBytes = 1_000_000
const stderrTailChars = 500
const decoder = new TextDecoder()

const extensionOf = (path: Path.Path, file: string) => path.extname(file).toLowerCase()

const normalizeExtension = (extension: string) => {
  const lower = extension.toLowerCase()
  return lower.startsWith('.') ? lower : `.${lower}`
}

const lookupDirectories = (input: FormatterDetection): ReadonlyArray<string> =>
  WorkspacePaths.ancestors({ path: input.path, from: input.path.dirname(input.file), root: input.root })

const manifestPaths = (input: FormatterDetection): ReadonlyArray<string> =>
  lookupDirectories(input).map(directory => input.path.join(directory, 'package.json'))

/** A dependency in any package.json between the file and the workspace root. */
const hasDependency = (input: FormatterDetection & { readonly name: string }): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    const manifests = yield* Effect.forEach(
      manifestPaths(input),
      absolute => WorkspacePaths.readSmallText({ fs: input.fs, absolute, limitBytes: manifestLimitBytes }),
      { concurrency: 'unbounded' },
    )

    return manifests.some(text => text !== undefined && WorkspacePaths.dependencyNames(WorkspacePaths.manifest(text)).includes(input.name))
  })

const firstExisting = (input: { readonly fs: FileSystem.FileSystem; readonly candidates: ReadonlyArray<string> }): Effect.Effect<Option.Option<string>> =>
  Effect.gen(function* () {
    const found = yield* Effect.forEach(input.candidates, absolute => input.fs.exists(absolute).pipe(Effect.orElseSucceed(() => false)), {
      concurrency: 'unbounded',
    })

    const index = found.findIndex(Boolean)
    return index === -1 ? Option.none() : Option.some(input.candidates[index] ?? '')
  })

const findFileUp = (input: FormatterDetection & { readonly name: string }): Effect.Effect<Option.Option<string>> =>
  firstExisting({ fs: input.fs, candidates: lookupDirectories(input).map(directory => input.path.join(directory, input.name)) })

/** `node_modules/.bin/<name>` from the file's directory up to the workspace root, so a pinned local binary wins over PATH. */
const localBinary = (input: FormatterDetection & { readonly name: string }): Effect.Effect<Option.Option<string>> =>
  firstExisting({
    fs: input.fs,
    candidates: lookupDirectories(input).map(directory => input.path.join(directory, 'node_modules', '.bin', input.name)),
  })

const detectedFormatter = (
  input: FormatterDetection & {
    readonly name: string
    readonly extensions: ReadonlyArray<string>
    readonly args: ReadonlyArray<string>
    readonly known: Effect.Effect<boolean>
  },
): Effect.Effect<Option.Option<ResolvedFormatter>> =>
  Effect.gen(function* () {
    const known = yield* input.known
    if (!known) return Option.none()
    const binary = yield* localBinary(input)

    return Option.some({
      name: input.name,
      extensions: input.extensions,
      command: [Option.getOrElse(binary, () => input.name), ...input.args],
      environment: undefined,
    })
  })

const anyOption = (items: ReadonlyArray<Option.Option<string>>) => items.some(Option.isSome)

const attemptFormatter = (input: {
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
  readonly root: string
  readonly absolute: string
  readonly formatter: ResolvedFormatter
  readonly timeoutMs: number
}): Effect.Effect<{ readonly ok: boolean; readonly message: string | undefined }> =>
  Effect.scoped(
    Effect.gen(function* () {
      const command = input.formatter.command.map(part => part.replaceAll('$FILE', input.absolute))
      const [binary, ...args] = command
      if (binary === undefined) return { ok: false, message: `${input.formatter.name}: empty command` }
      const spawned = yield* Effect.result(
        input.spawner.spawn(
          ChildProcess.make(binary, args, {
            cwd: input.root,
            stdin: 'ignore',
            stdout: 'pipe',
            stderr: 'pipe',
            extendEnv: true,
            forceKillAfter: '1 second',
            env: input.formatter.environment,
          }),
        ),
      )
      if (spawned._tag === 'Failure') return { ok: false, message: `${input.formatter.name} could not start (${binary}): ${spawned.failure.message}` }
      const handle = spawned.success
      const stderr = yield* Ref.make('')
      const finished = Effect.all(
        [
          handle.exitCode,
          handle.stderr.pipe(Stream.runForEach(chunk => Ref.update(stderr, tail => (tail + decoder.decode(chunk, { stream: true })).slice(-stderrTailChars)))),
          Stream.runDrain(handle.stdout),
        ],
        { concurrency: 'unbounded' },
      )
      const completed = yield* Effect.timeoutOption(finished, Duration.millis(input.timeoutMs))
      if (Option.isNone(completed)) return { ok: false, message: `${input.formatter.name} timed out after ${input.timeoutMs} ms` }
      const [exitCode] = completed.value
      if (Number(exitCode) === 0) return { ok: true, message: undefined }
      const tail = (yield* Ref.get(stderr)).trim()

      return { ok: false, message: `${input.formatter.name} exited ${Number(exitCode)}${tail === '' ? '' : `: ${tail}`}` }
    }),
  ).pipe(
    Effect.catchCause(cause => Effect.succeed({ ok: false, message: `${input.formatter.name} failed: ${cause.toString()}` })),
    Effect.withSpan('formatter run', { attributes: { formatter: input.formatter.name } }),
  )

/** Runs the first formatter that succeeds; every one it tried is reported when none does. */
const runFormatters = (input: {
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
  readonly root: string
  readonly absolute: string
  readonly formatters: ReadonlyArray<ResolvedFormatter>
  readonly timeoutMs: number
}): Effect.Effect<FormatOutcome> => {
  const from = (index: number, firstError: string | undefined): Effect.Effect<FormatOutcome> =>
    Effect.gen(function* () {
      const formatter = input.formatters[index]
      if (formatter === undefined) return { formatted: false, error: firstError }
      const attempt = yield* attemptFormatter({ ...input, formatter })
      if (attempt.ok) return { formatted: true, error: firstError }
      return yield* from(index + 1, firstError ?? attempt.message)
    })
  return from(0, undefined)
}

/** Formatting: configured formatters first, then detection, then a bounded run. Failures are outcomes, never thrown. */
export class Formatting {
  static resolveConfigured(spec: FormatterSpec, index: number): ResolvedFormatter {
    return {
      name: spec.name ?? `custom-${index + 1}`,
      extensions: spec.extensions.map(normalizeExtension),
      command: spec.command,
      environment: spec.environment,
    }
  }

  /**
   * The built-in detections, in priority order: a project's own oxfmt, prettier or biome wins over a language toolchain.
   * Detection reads package.json and config files between the file and the workspace root, once per write (see README).
   */
  static detect(input: FormatterDetection): Effect.Effect<ReadonlyArray<ResolvedFormatter>> {
    return Effect.gen(function* () {
      const oxfmt = yield* detectedFormatter({
        ...input,
        name: 'oxfmt',
        extensions: jsExtensions,
        args: ['$FILE'],
        known: hasDependency({ ...input, name: 'oxfmt' }),
      })
      const prettier = yield* detectedFormatter({
        ...input,
        name: 'prettier',
        extensions: jsExtensions,
        args: ['--write', '$FILE'],
        known: hasDependency({ ...input, name: 'prettier' }),
      })
      const biome = yield* detectedFormatter({
        ...input,
        name: 'biome',
        extensions: jsExtensions,
        args: ['format', '--write', '$FILE'],
        known: Effect.gen(function* () {
          const dependency = yield* hasDependency({ ...input, name: '@biomejs/biome' })
          if (dependency) return true
          const configs = yield* Effect.forEach(['biome.json', 'biome.jsonc'], name => findFileUp({ ...input, name }), {
            concurrency: 'unbounded',
          })

          return anyOption(configs)
        }),
      })
      const gofmt = yield* detectedFormatter({
        ...input,
        name: 'gofmt',
        extensions: ['.go'],
        args: ['-w', '$FILE'],
        known: Effect.map(findFileUp({ ...input, name: 'go.mod' }), Option.isSome),
      })
      const rustfmt = yield* detectedFormatter({
        ...input,
        name: 'rustfmt',
        extensions: ['.rs'],
        args: ['--edition', '2021', '$FILE'],
        known: Effect.map(findFileUp({ ...input, name: 'Cargo.toml' }), Option.isSome),
      })
      const ruff = yield* detectedFormatter({
        ...input,
        name: 'ruff',
        extensions: ['.py', '.pyi'],
        args: ['format', '$FILE'],
        known: Effect.gen(function* () {
          const configs = yield* Effect.forEach(['ruff.toml', '.ruff.toml'], name => findFileUp({ ...input, name }), {
            concurrency: 'unbounded',
          })
          if (anyOption(configs)) return true
          const pyproject = yield* findFileUp({ ...input, name: 'pyproject.toml' })
          if (Option.isNone(pyproject)) return false
          const text = yield* WorkspacePaths.readSmallText({ fs: input.fs, absolute: pyproject.value, limitBytes: manifestLimitBytes })

          return text !== undefined && (text.includes('[tool.ruff]') || text.includes('"ruff"') || text.includes('ruff=='))
        }),
      })

      return [oxfmt, prettier, biome, gofmt, rustfmt, ruff].flatMap(Option.toArray)
    })
  }

  /** Formatters for one file: configured ones win; otherwise detection, limited to the file's extension. */
  static forFile(
    input: FormatterDetection & { readonly configured: ReadonlyArray<ResolvedFormatter>; readonly detect: boolean },
  ): Effect.Effect<ReadonlyArray<ResolvedFormatter>> {
    return Effect.gen(function* () {
      const extension = extensionOf(input.path, input.file)
      const configured = input.configured.filter(formatter => formatter.extensions.includes(extension))
      if (configured.length > 0) return configured
      if (!input.detect) return []
      const detected = yield* Formatting.detect(input)

      return detected.filter(formatter => formatter.extensions.includes(extension))
    })
  }

  /** Formats one file; a formatter failure is an outcome, never a failed write. */
  static file(input: {
    readonly fs: FileSystem.FileSystem
    readonly path: Path.Path
    readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
    readonly root: string
    readonly absolute: string
    readonly configured: ReadonlyArray<ResolvedFormatter>
    readonly detect: boolean
    readonly timeoutMs: number
  }): Effect.Effect<FormatOutcome> {
    return Effect.gen(function* () {
      const formatters = yield* Formatting.forFile({
        fs: input.fs,
        path: input.path,
        root: input.root,
        file: input.absolute,
        configured: input.configured,
        detect: input.detect,
      })
      if (formatters.length === 0) return { formatted: false, error: undefined }
      return yield* runFormatters({ spawner: input.spawner, root: input.root, absolute: input.absolute, formatters, timeoutMs: input.timeoutMs })
    })
  }

  /** Formats several changed files; `formatted` is true when at least one formatter ran successfully. */
  static files(input: {
    readonly fs: FileSystem.FileSystem
    readonly path: Path.Path
    readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
    readonly root: string
    readonly files: ReadonlyArray<string>
    readonly configured: ReadonlyArray<ResolvedFormatter>
    readonly detect: boolean
    readonly timeoutMs: number
  }): Effect.Effect<FormatOutcome> {
    return Effect.gen(function* () {
      const outcomes = yield* Effect.forEach(
        input.files,
        absolute =>
          Formatting.file({
            fs: input.fs,
            path: input.path,
            spawner: input.spawner,
            root: input.root,
            absolute,
            configured: input.configured,
            detect: input.detect,
            timeoutMs: input.timeoutMs,
          }),
        { concurrency: 1 },
      )

      return {
        formatted: outcomes.some(outcome => outcome.formatted),
        error: outcomes.map(outcome => outcome.error).find(error => error !== undefined),
      }
    })
  }
}
