import * as NodeServices from '@effect/platform-node/NodeServices'
import { Cause, ConfigProvider, Console, Context, Effect, Exit, Fiber, FileSystem, Layer, Path, Record, Runtime, Semaphore, Sink, Stdio, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/** What a tool's file exports as `program`, for its own `import.meta.main` and for this runner. */
type Program = Effect.Effect<unknown, unknown, NodeServices.NodeServices>

interface Start {
  readonly args?: ReadonlyArray<string> | undefined
  /** The folder the tool starts in; the test's own when unnamed. */
  readonly cwd?: string | undefined
  /** Added over the test's own environment; `undefined` removes a name. */
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  /** `false` when `env` is the whole environment. */
  readonly extendEnv?: boolean | undefined
  readonly stdin?: string | undefined
}

export interface Ended {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

/** `process.exitCode` belongs to the whole worker, so one program at a time may set it. */
const turn = Semaphore.makeUnsafe(1)

const environment = (start: Start) =>
  Record.filter({ ...(start.extendEnv === false ? {} : globalThis.process.env), ...start.env }, (value): value is string => value !== undefined)

/** `resolve` and `relative` start from the program's folder: a worker thread cannot change its own. */
const pathFrom = (path: Path.Path, cwd: string): Path.Path => {
  const resolve: Path.Path['resolve'] = (...parts) => path.resolve(cwd, ...parts)
  return { ...path, resolve, relative: (from, to) => path.relative(resolve(from), resolve(to)) }
}

/** Every file call that takes a path, from the program's folder; `make` builds the others (`readFileString`, `exists`…) on these. */
const filesFrom = (fs: FileSystem.FileSystem, path: Path.Path): FileSystem.FileSystem => {
  const at = (file: string) => path.resolve(file)
  return FileSystem.make({
    ...fs,
    access: (file, options) => fs.access(at(file), options),
    chmod: (file, mode) => fs.chmod(at(file), mode),
    chown: (file, uid, gid) => fs.chown(at(file), uid, gid),
    copy: (from, to, options) => fs.copy(at(from), at(to), options),
    copyFile: (from, to) => fs.copyFile(at(from), at(to)),
    link: (from, to) => fs.link(at(from), at(to)),
    lstat: file => fs.lstat(at(file)),
    makeDirectory: (file, options) => fs.makeDirectory(at(file), options),
    open: (file, options) => fs.open(at(file), options),
    readDirectory: (file, options) => fs.readDirectory(at(file), options),
    readDirectoryEntries: file => fs.readDirectoryEntries(at(file)),
    readFile: file => fs.readFile(at(file)),
    readLink: file => fs.readLink(at(file)),
    realPath: file => fs.realPath(at(file)),
    remove: (file, options) => fs.remove(at(file), options),
    rename: (from, to) => fs.rename(at(from), at(to)),
    stat: file => fs.stat(at(file)),
    // A link's first argument is the text it holds, not a path to open.
    symlink: (from, to) => fs.symlink(from, at(to)),
    truncate: (file, length) => fs.truncate(at(file), length),
    utimes: (file, atime, mtime) => fs.utimes(at(file), atime, mtime),
    watch: (file, options) => fs.watch(at(file), options),
    writeFile: (file, data, options) => fs.writeFile(at(file), data, options),
  })
}

type Collect = (stream: 'out' | 'err') => Sink.Sink<void, string | Uint8Array>

/** What a child writes to a stream it inherits is part of what the program printed. */
const inherited = <A>(output: A | 'inherit', stream: Sink.Sink<void, Uint8Array>) => (output === 'inherit' ? Sink.as(stream, new Uint8Array()) : output)

/** A command that names no folder or environment gets the program's, as a child of a real start would. */
const spawnerFrom = (input: {
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
  readonly path: Path.Path
  readonly env: Record<string, string>
  readonly collect: Collect
}) => {
  const { spawner, path, env, collect } = input
  const placed = (command: ChildProcess.Command): ChildProcess.Command => {
    if (command._tag === 'PipedCommand') return ChildProcess.pipeTo(placed(command.left), placed(command.right), command.options)
    const own = command.options.env
    return ChildProcess.make(command.command, command.args, {
      ...command.options,
      cwd: path.resolve(command.options.cwd ?? '.'),
      env: own === undefined || command.options.extendEnv === true ? { ...env, ...own } : own,
      extendEnv: false,
      stdout: inherited(command.options.stdout, collect('out')),
      stderr: inherited(command.options.stderr, collect('err')),
    })
  }
  return ChildProcessSpawner.make(command => spawner.spawn(placed(command)))
}

const services = (input: { readonly start: Start; readonly env: Record<string, string>; readonly said: { out: string; err: string } }) => {
  const { start, env, said } = input
  const collect: Collect = stream => {
    const decoder = new TextDecoder()
    return Sink.forEach((chunk: string | Uint8Array) =>
      Effect.sync(() => {
        said[stream] += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true })
      }),
    )
  }
  const placed = Layer.effectContext(
    Effect.gen(function* () {
      const real = yield* Path.Path
      const path = pathFrom(real, start.cwd ?? real.resolve('.'))
      const fs = filesFrom(yield* FileSystem.FileSystem, path)
      const spawner = spawnerFrom({ spawner: yield* ChildProcessSpawner.ChildProcessSpawner, path, env, collect })

      return (yield* Effect.context<NodeServices.NodeServices>()).pipe(
        context => Context.add(context, Path.Path, path),
        context => Context.add(context, FileSystem.FileSystem, fs),
        context => Context.add(context, ChildProcessSpawner.ChildProcessSpawner, spawner),
      )
    }),
  )
  const stdio = Stdio.layerTest({
    args: Effect.succeed(start.args ?? []),
    stdin: start.stdin === undefined ? Stream.empty : Stream.encodeText(Stream.make(start.stdin)),
    stdout: () => collect('out'),
    stderr: () => collect('err'),
  })
  return placed.pipe(Layer.provide(Layer.merge(NodeServices.layer, stdio)))
}

/** Runs `program` with the services of a start of its own, and answers how it ended and what it printed. */
const run = Effect.fnUntraced(function* <A>(program: Effect.Effect<A, unknown, NodeServices.NodeServices>, start: Start) {
  const said = { out: '', err: '' }
  const env = environment(start)
  const line =
    (stream: 'out' | 'err') =>
    (...parts: ReadonlyArray<unknown>) => {
      said[stream] += `${parts.join(' ')}\n`
    }
  const console: Console.Console = Object.assign(Object.create(globalThis.console), {
    log: line('out'),
    info: line('out'),
    debug: line('out'),
    error: line('err'),
    warn: line('err'),
  })
  const placed = program.pipe(
    // What `NodeRuntime.runMain` does with a failure.
    Effect.tapCause(cause => (Runtime.getErrorReported(Cause.squash(cause)) ? Effect.logError(cause) : Effect.void)),
    Effect.provide(services({ start, env, said })),
    Effect.provideService(Console.Console, console),
    Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env })),
  )
  // A runtime of its own: the test's clock and console are not the tool's.
  // A test that ends early waits for the tool's own cleanup, as `runMain` does on a signal.
  const exit = yield* Effect.acquireUseRelease(
    Effect.sync(() => Effect.runFork(placed)),
    fiber => Fiber.await(fiber),
    fiber => Fiber.interrupt(fiber),
  )
  const code = yield* Effect.callback<number>(resume => Runtime.defaultTeardown(exit, value => resume(Effect.succeed(value))))

  return { exit, code, stdout: said.out, stderr: said.err }
})

/**
 * Runs a tool's own `program` in this process, answering what `node <tool>.ts` answers: its exit code and what it
 * printed. A Node start loads Effect again for 0.3 to 1.5 s of CPU before the tool's first line runs; this takes the
 * milliseconds the decision itself takes. The commands the tool starts are real, in the folder and environment given.
 * Two calls run one after the other; `runCoded` has no such turn.
 *
 * It does not prove the file's last line, `if (import.meta.main) …`: keep one real start per tool for that. A tool that
 * reads `process.argv`, `process.env` or `process.cwd()` itself sees the test's, so read `Stdio`, `Config` and `Path`.
 */
export const runProgram = (program: Program, start: Start = {}): Effect.Effect<Ended> =>
  turn.withPermit(
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const before = globalThis.process.exitCode
        globalThis.process.exitCode = undefined
        return before
      }),
      () =>
        Effect.map(run(program, start), ({ code, stdout, stderr }) => ({
          // A program that succeeds can still have set the code its process ends with.
          code: code === 0 ? Number(globalThis.process.exitCode ?? 0) : code,
          stdout,
          stderr,
        })),
      before =>
        Effect.sync(() => {
          globalThis.process.exitCode = before
        }),
    ),
  )

/** `runProgram` for a tool whose program answers its exit code instead of setting it: any number run side by side. */
export const runCoded = (program: Effect.Effect<number, unknown, NodeServices.NodeServices>, start: Start = {}): Effect.Effect<Ended> =>
  Effect.map(run(program, start), ({ exit, code, stdout, stderr }) => ({ code: Exit.isSuccess(exit) ? exit.value : code, stdout, stderr }))
