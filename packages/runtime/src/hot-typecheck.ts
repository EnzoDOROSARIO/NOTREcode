import { Host } from '@notrecode/host'
import { watchTree } from '@notrecode/plugin-host'
import { Effect, Path, Queue, Ref, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * `notre serve --hot` type errors (verification/bench/hmr/README.md, "Type errors under `--hot`"): reported, not blocking. No scoped
 * check met the owner's 2 s bound on the M4 under load, so a save is served as before and the packages it touched are then
 * checked in the background by the repository's own `node tooling/typecheck/main.ts <package>…` (tsrs, persisted
 * incremental state). Each package's errors are a `hot:` line and its own health entry; its next clean check answers it.
 */
export interface HotTypecheckOptions {
  /** The checkout root: where `tooling/typecheck/main.ts` lives. */
  readonly root: string
  readonly report: (line: string) => Effect.Effect<void>
  readonly reportHealth: (input: {
    readonly source: string
    readonly problem: string
    readonly hint: string
    readonly error?: string
    readonly status?: 'recovered'
  }) => Effect.Effect<void>
}

/** A package to check: its directory and the name its health entry carries. */
export interface TypecheckedPackage {
  readonly root: string
  readonly name: string
}

/** The one checker a server runs. */
export interface HotTypecheck {
  /** Queues the packages a save touched. */
  readonly queue: (packages: ReadonlyArray<TypecheckedPackage>) => Effect.Effect<void>
  /** Takes over a problem an earlier server reported (`problem` as its health entry has it) and queues its package, so a clean check answers it. */
  readonly inherit: (open: { readonly package: TypecheckedPackage; readonly problem: string }) => Effect.Effect<void>
  /** The packages whose latest save has no result yet. */
  readonly unfinished: Effect.Effect<ReadonlyArray<TypecheckedPackage>>
  /** Starts no check and reports none until `resume`: this server is handing over, and the next one checks `unfinished`. */
  readonly pause: Effect.Effect<void>
  /** Checks again, first what is `unfinished`: the next server did not take over. */
  readonly resume: Effect.Effect<void>
}

/** The health source a package's type errors are kept under. */
export const typesSource = (name: string) => `${typesSourcePrefix}${name}`
export const typesSourcePrefix = 'hot:types '

/** A workspace package root is `<area>/<name>`: the first two segments of a file's checkout path. */
const packageAreas = new Set(['apps', 'packages', 'plugins'])

/** The source files a save may touch: TypeScript and its variants, never tests or hidden paths. */
export const isHotSourceFile = (file: string) =>
  /\.(?:ts|tsx|mts)$/u.test(file) && !/\.test\.tsx?$/u.test(file) && !file.split(/[\\/]/u).some(part => part.startsWith('.'))

/**
 * The workspace package a saved file belongs to, named by its checkout directory (`packages/runtime`, `apps/web`);
 * `undefined` for a file outside one (the lockfile).
 */
const typecheckedPackageOf = Effect.fn('hot typecheck package of')(function* (input: { readonly root: string; readonly file: string }) {
  const path = yield* Path.Path
  const [area, name] = path.relative(input.root, input.file).split(path.sep)
  if (area === undefined || name === undefined || !packageAreas.has(area) || name === '..') return undefined

  return { root: path.resolve(input.root, area, name), name: `${area}/${name}` } satisfies TypecheckedPackage
})

/** Queues the package a saved file touched, when it belongs to one. */
export const typecheckSavedFile = Effect.fn('hot typecheck saved file')(function* (input: {
  readonly root: string
  readonly file: string
  readonly typecheck: Pick<HotTypecheck, 'queue'>
}) {
  const packageToCheck = yield* typecheckedPackageOf({ root: input.root, file: input.file })
  if (packageToCheck === undefined) return
  yield* input.typecheck.queue([packageToCheck])
})

/** Watches one source directory and queues the package of every save under it. */
export const watchHotTypecheck = Effect.fn('hot typecheck watch')(function* (options: {
  readonly root: string
  readonly directory: string
  readonly typecheck: Pick<HotTypecheck, 'queue'>
  readonly onReady?: (() => void) | undefined
}) {
  const path = yield* Path.Path
  yield* watchTree({
    root: options.directory,
    recursive: true,
    ...(options.onReady === undefined ? {} : { onReady: options.onReady }),
  }).pipe(
    Stream.filter(event => isHotSourceFile(path.relative(options.directory, event.path))),
    Stream.runForEach(event => typecheckSavedFile({ root: options.root, file: event.path, typecheck: options.typecheck })),
  )
})

/** One tsrs diagnostic line: `plugins/a/src/b.ts(12,3): error TS2322: …`, relative to the checkout. */
const diagnosticLine = /^([^\s(][^(]*)\((\d+),(\d+)\): error (TS\d+): (.*)$/u

const parseDiagnostic = (line: string) => {
  const [, file, row, column, code, message] = diagnosticLine.exec(line.trim()) ?? []
  if (file === undefined || row === undefined || column === undefined || code === undefined || message === undefined) return []
  return [{ file, row, column, code, message }]
}

/**
 * Starts the checker in the current scope. One check runs at a time and the packages saved meanwhile make the next one:
 * an interrupted tsrs would leave its incremental state half written, so a pause lets a running check end and drops what
 * it says.
 */
export const startHotTypecheck = Effect.fn('hot typecheck start')(function* (options: HotTypecheckOptions) {
  const path = yield* Path.Path
  const host = yield* Host
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  /** By root. Each queueing puts a new object, so a check ends only the entries it started with, not a save made meanwhile. */
  const unfinished = yield* Ref.make<ReadonlyMap<string, TypecheckedPackage>>(new Map())
  const paused = yield* Ref.make(false)
  const wake = yield* Queue.unbounded<void>()
  /** Each package's open problem, by its health source. */
  const failing = yield* Ref.make(new Map<string, string>())

  const run = (packages: ReadonlyArray<TypecheckedPackage>) =>
    Effect.gen(function* () {
      const relativeRoots = packages.map(each => path.relative(options.root, each.root))
      const handle = yield* spawner.spawn(
        ChildProcess.make(host.execPath, [path.join(options.root, 'tooling', 'typecheck', 'main.ts'), ...relativeRoots], {
          cwd: options.root,
          stdin: 'ignore',
        }),
      )
      const [stdout, stderr] = yield* Effect.all([Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))], {
        concurrency: 2,
      })
      const code = yield* handle.exitCode
      if (yield* Ref.get(paused)) return
      const diagnostics = `${stdout}\n${stderr}`.split('\n').flatMap(parseDiagnostic)
      if (code !== 0 && diagnostics.length === 0) {
        yield* options.report(`hot: the type check of ${relativeRoots.join(', ')} did not run (exit ${code}): ${`${stderr}${stdout}`.trim().slice(-300)}`)
        return
      }
      yield* Effect.forEach(
        packages,
        each =>
          Effect.gen(function* () {
            const source = typesSource(each.name)
            const own = diagnostics.filter(diagnostic => path.join(options.root, diagnostic.file).startsWith(`${each.root}${path.sep}`))
            const previous = (yield* Ref.get(failing)).get(source)
            const [first] = own
            if (first === undefined) {
              if (previous === undefined) return
              yield* Ref.update(failing, all => new Map([...all].filter(([key]) => key !== source)))
              yield* options.reportHealth({ source, problem: previous, hint: 'A later check of its saves found no type errors.', status: 'recovered' })
              yield* options.report(`hot: ${each.name} type-checks again`)
              return
            }
            const more = own.length > 1 ? ` (and ${own.length - 1} more)` : ''
            const problem = `${each.name} has type errors: ${first.file}:${first.row}:${first.column} ${first.code} ${first.message}${more}`
            if (previous === problem) return
            if (previous !== undefined)
              yield* options.reportHealth({ source, problem: previous, hint: 'A later check found other errors.', status: 'recovered' })
            yield* Ref.update(failing, all => new Map(all).set(source, problem))
            yield* options.reportHealth({
              source,
              problem,
              hint: `The save is served anyway. Fix it and save: the next check answers this. node --run typecheck -- ${path.relative(options.root, each.root)} lists every error.`,
            })
            yield* options.report(`hot: ${problem}`)
          }),
        { discard: true },
      )
    }).pipe(Effect.scoped)

  yield* Effect.gen(function* () {
    while (true) {
      yield* Queue.takeAll(wake)
      const packages = [...(yield* Ref.get(unfinished)).values()]
      if (packages.length === 0 || (yield* Ref.get(paused))) continue
      yield* run(packages).pipe(Effect.catchCause(cause => options.report(`hot: the type check could not run: ${String(cause)}`)))
      // Paused meanwhile: the result was dropped, so its packages stay for `resume` or for the next server.
      if (yield* Ref.get(paused)) continue
      yield* Ref.update(unfinished, all => new Map([...all].filter(([, each]) => !packages.includes(each))))
    }
  }).pipe(Effect.forkScoped)

  const wakeUp = Effect.sync(() => void Queue.offerUnsafe(wake, undefined))
  const queue: HotTypecheck['queue'] = packages =>
    Ref.update(unfinished, all => new Map([...all, ...packages.map(({ root, name }) => [root, { root, name }] as const)])).pipe(Effect.andThen(wakeUp))

  return {
    queue,
    inherit: open => Ref.update(failing, all => new Map(all).set(typesSource(open.package.name), open.problem)).pipe(Effect.andThen(queue([open.package]))),
    unfinished: Effect.map(Ref.get(unfinished), all => [...all.values()]),
    pause: Ref.set(paused, true),
    resume: Ref.set(paused, false).pipe(Effect.andThen(wakeUp)),
  } satisfies HotTypecheck
})
