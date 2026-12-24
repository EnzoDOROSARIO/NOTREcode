import * as NodeServices from '@effect/platform-node/NodeServices'
// oxlint-disable-next-line no-restricted-imports -- a tool's printed values must read as Node prints them; Effect has no such formatter.
import { Console as NodeConsole } from 'node:console'
import { Cause, ConfigProvider, Console, Context, Effect, Fiber, FileSystem, Layer, Path, Record, Runtime, Sink, Stdio, Stream, Tracer } from 'effect'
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

type ExitCode = typeof globalThis.process.exitCode

/** What one program set as its exit code. */
interface Slot {
  code: ExitCode
}

/** The program whose step runs now. */
let stepping: Slot | undefined

/**
 * `process.exitCode` belongs to the whole worker, and programs run side by side. Effect calls a tracer's `context` around
 * each step of a fiber, which nothing interrupts: the worker's code is the program's own for that long, then put back.
 */
const ownExitCode = (tracer: Tracer.Tracer, slot: Slot): Tracer.Tracer =>
  Tracer.make({
    span: options => tracer.span(options),
    context: (step, fiber) => {
      // A step that starts another fiber of the same program at once.
      if (stepping === slot) return step['~effect/Effect/evaluate'](fiber)
      // oxlint-disable-next-line antislop/no-passthrough-variable -- a snapshot: `stepping` changes in the next lines and is put back from it.
      const outer = stepping
      const before = globalThis.process.exitCode
      stepping = slot
      globalThis.process.exitCode = slot.code
      try {
        return step['~effect/Effect/evaluate'](fiber)
      } finally {
        slot.code = globalThis.process.exitCode
        globalThis.process.exitCode = before
        stepping = outer
      }
    },
  })

const environment = (start: Start) =>
  Record.filter({ ...(start.extendEnv === false ? {} : globalThis.process.env), ...start.env }, (value): value is string => value !== undefined)

/** `resolve` and `relative` start from the program's folder: a worker thread cannot change its own. */
const pathFrom = (path: Path.Path, cwd: string): Path.Path => {
  const resolve: Path.Path['resolve'] = (...parts) => path.resolve(cwd, ...parts)
  return Path.make({
    ...path,
    resolve,
    relative: (from, to) => path.relative(resolve(from), resolve(to)),
    // A URL keeps the slash a folder's name ends with, and `resolve` drops it.
    toFileUrl: file => path.toFileUrl(path.isAbsolute(file) ? file : `${resolve(file)}${file.endsWith('/') ? '/' : ''}`),
  })
}

/** Every file call that takes a path, from the program's folder; `make` builds the others (`readFileString`, `exists`…) on these. */
const filesFrom = (input: { readonly fs: FileSystem.FileSystem; readonly path: Path.Path; readonly env: Record<string, string> }): FileSystem.FileSystem => {
  const { fs, path, env } = input
  const at = (file: string) => path.resolve(file)
  // Node's own order for a temporary folder, read from the program's environment.
  const temporary = env['TMPDIR'] || env['TMP'] || env['TEMP'] || '/tmp'
  const temp =
    <O extends { readonly directory?: string | undefined }, E, R>(make: (options: O & { readonly directory: string }) => Effect.Effect<string, E, R>) =>
    (options?: O) => {
      const folder = options?.directory || temporary
      // SAFETY: only the file system's own calls leave the options out, and each of their fields is optional.
      const made = make({ ...(options as O), directory: at(folder) })
      // A folder named from the program's own is answered from there too.
      return path.isAbsolute(folder) ? made : Effect.map(made, file => path.relative('.', file))
    }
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
    makeTempDirectory: temp(fs.makeTempDirectory),
    makeTempDirectoryScoped: temp(fs.makeTempDirectoryScoped),
    makeTempFile: temp(fs.makeTempFile),
    makeTempFileScoped: temp(fs.makeTempFileScoped),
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
const inherited = <C extends { readonly stream?: ChildProcess.CommandOutput | undefined }>(
  output: ChildProcess.CommandOutput | C | undefined,
  stream: Sink.Sink<void, Uint8Array>,
) => {
  const own = Sink.as(stream, new Uint8Array())
  if (output === 'inherit') return own

  return typeof output === 'object' && 'stream' in output && output.stream === 'inherit' ? { ...output, stream: own } : output
}

/** A child that inherits its input reads the program's. */
const inheritedInput = (input: ChildProcess.CommandOptions['stdin'], own: Stream.Stream<Uint8Array>) => {
  if (input === 'inherit') return own

  return typeof input === 'object' && 'stream' in input && input.stream === 'inherit' ? { ...input, stream: own } : input
}

const inherits = (output: ChildProcess.CommandOptions['stdout'] | ChildProcess.CommandOptions['stderr']) =>
  output === 'inherit' || (typeof output === 'object' && 'stream' in output && output.stream === 'inherit')

const lastStage = (command: ChildProcess.Command): ChildProcess.StandardCommand => (command._tag === 'PipedCommand' ? lastStage(command.right) : command)

/**
 * How long an exited child's output may stay open: a process it left behind can hold the pipe for ever. What the child
 * itself wrote is in the pipe already, so turns of the event loop read it; several short sleeps are several turns, also
 * after a stall in which one long sleep would be over at once.
 */
const heldOpen = Effect.repeat(Effect.sleep('50 millis'), { times: 9 })

/** A command that names no folder or environment gets the program's, as a child of a real start would. */
const spawnerFrom = (input: {
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
  readonly path: Path.Path
  readonly env: Record<string, string>
  readonly stdin: Stream.Stream<Uint8Array>
  readonly collect: Collect
}) => {
  const { spawner, path, env, stdin, collect } = input
  const placed = (command: ChildProcess.Command): ChildProcess.Command => {
    if (command._tag === 'PipedCommand') return ChildProcess.pipeTo(placed(command.left), placed(command.right), command.options)
    const own = command.options.env
    return ChildProcess.make(command.command, command.args, {
      ...command.options,
      cwd: path.resolve(command.options.cwd ?? '.'),
      env: own === undefined || command.options.extendEnv === true ? { ...env, ...own } : own,
      extendEnv: false,
      stdin: inheritedInput(command.options.stdin, stdin),
      stdout: inherited(command.options.stdout, collect('out')),
      stderr: inherited(command.options.stderr, collect('err')),
    })
  }
  return ChildProcessSpawner.make(
    Effect.fnUntraced(function* (command) {
      const child = yield* spawner.spawn(placed(command))
      // The streams the caller could read are the last stage's.
      const last = lastStage(command)
      const out = inherits(last.options.stdout)
      const err = inherits(last.options.stderr)
      if (!out && !err) return child
      // A child writes to what it inherits whether or not its starter reads the handle, so these are read here.
      const readers = yield* Effect.forEach([...(out ? [child.stdout] : []), ...(err ? [child.stderr] : [])], stream =>
        Effect.forkScoped(Stream.runDrain(stream)),
      )
      const read = Effect.raceFirst(Effect.forEach(readers, Fiber.join, { concurrency: 'unbounded', discard: true }), heldOpen)
      const stdout = out ? Stream.empty : child.stdout
      const stderr = err ? Stream.empty : child.stderr

      return ChildProcessSpawner.makeHandle({
        ...child,
        // The exit can be known before the last lines were read, and a program that ended then would lose them.
        exitCode: Effect.tap(child.exitCode, () => read),
        exitStatus: Effect.tap(child.exitStatus, () => read),
        stdout,
        stderr,
        all: Stream.merge(stdout, stderr),
      })
    }),
  )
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
  // What one reader took, the tool or a child that inherits it, the next one does not get.
  let typed = start.stdin ?? ''
  const stdin = Stream.suspend(() => {
    // oxlint-disable-next-line antislop/no-passthrough-variable -- a snapshot: `typed` is emptied in the next line.
    const left = typed
    typed = ''
    return left === '' ? Stream.empty : Stream.encodeText(Stream.make(left))
  })
  const placed = Layer.effectContext(
    Effect.gen(function* () {
      const real = yield* Path.Path
      const files = yield* FileSystem.FileSystem
      const cwd = start.cwd ?? real.resolve('.')
      // A process that starts in a linked folder is in the folder behind the link: macOS's temporary folder is one.
      const path = pathFrom(real, yield* Effect.orElseSucceed(files.realPath(cwd), () => cwd))
      const fs = filesFrom({ fs: files, path, env })
      const spawner = spawnerFrom({ spawner: yield* ChildProcessSpawner.ChildProcessSpawner, path, env, stdin, collect })

      return (yield* Effect.context<NodeServices.NodeServices>()).pipe(
        context => Context.add(context, Path.Path, path),
        context => Context.add(context, FileSystem.FileSystem, fs),
        context => Context.add(context, ChildProcessSpawner.ChildProcessSpawner, spawner),
      )
    }),
  )
  const stdio = Stdio.layerTest({
    args: Effect.succeed(start.args ?? []),
    stdin,
    stdout: () => collect('out'),
    stderr: () => collect('err'),
  })
  return placed.pipe(Layer.provide(Layer.merge(NodeServices.layer, stdio)))
}

/** Node's console over a stream that is not a terminal, as a started tool has: its formatting, groups and tables are Node's. */
const consoleOver = (said: { out: string; err: string }): Console.Console => {
  const stream = (name: 'out' | 'err'): NodeJS.WritableStream =>
    Object.assign(Object.create(globalThis.process.stdout), {
      write: (text: string) => {
        said[name] += text
        return true
      },
    })
  return new NodeConsole({ stdout: stream('out'), stderr: stream('err'), ignoreErrors: false, colorMode: false })
}

/**
 * Runs a tool's own `program` in this process, answering what `node <tool>.ts` answers: its exit code and what it
 * printed. A Node start loads Effect again for 0.3 to 1.5 s of CPU before the tool's first line runs; this takes the
 * milliseconds the decision itself takes. The commands the tool starts are real, in the folder and environment given.
 * Any number run side by side, each with an exit code of its own.
 *
 * It does not prove the file's last line, `if (import.meta.main) …`: keep one real start per tool for that. A tool that
 * reads `process.argv`, `process.env` or `process.cwd()` itself sees the test's, so read `Stdio`, `Config` and `Path`;
 * and one that sets `process.exitCode` in a plain callback, outside any effect, sets the test's.
 */
export const runProgram = Effect.fnUntraced(function* (program: Program, start: Start = {}) {
  const said = { out: '', err: '' }
  const env = environment(start)
  const slot: Slot = { code: undefined }
  const placed = Effect.tracer.pipe(
    Effect.flatMap(tracer => Effect.provideService(program, Tracer.Tracer, ownExitCode(tracer, slot))),
    // What `NodeRuntime.runMain` does with a failure.
    Effect.tapCause(cause => (Runtime.getErrorReported(Cause.squash(cause)) ? Effect.logError(cause) : Effect.void)),
    Effect.provide(services({ start, env, said })),
    Effect.provideService(Console.Console, consoleOver(said)),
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

  // A program that succeeds can still have set the code its process ends with.
  return { code: code === 0 ? Number(slot.code ?? 0) : code, stdout: said.out, stderr: said.err } satisfies Ended
})

/** `runProgram` for a tool whose program answers its exit code, which its last line then sets. */
export const runCoded = (program: Effect.Effect<number, unknown, NodeServices.NodeServices>, start: Start = {}): Effect.Effect<Ended> =>
  runProgram(
    Effect.flatMap(program, code =>
      Effect.sync(() => {
        globalThis.process.exitCode = code
      }),
    ),
    start,
  )
