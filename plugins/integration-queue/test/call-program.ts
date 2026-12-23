import * as NodeServices from '@effect/platform-node/NodeServices'
import { Cause, ConfigProvider, Console, Context, Effect, FileSystem, Layer, Path, Runtime, Stdio, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { program as landerProgram } from '../src/lander-main.ts'

interface CallOptions {
  readonly args: ReadonlyArray<string>
  readonly env?: Record<string, string>
  /** The folder the program runs in: what it reads by a relative path and the processes it starts begin there. */
  readonly cwd?: string
}

/** This process has one folder for all its tests, so the services a program resolves a relative path with start from `cwd` instead. */
const servicesIn = (cwd: string) =>
  Layer.effectContext(
    Effect.gen(function* () {
      const path = yield* Path.Path
      const files = yield* FileSystem.FileSystem
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const at = (file: string) => path.resolve(cwd, file)

      return Context.make(Path.Path, {
        ...path,
        resolve: (...segments) => path.resolve(cwd, ...segments),
        relative: (from, to) => path.relative(at(from), at(to)),
      }).pipe(
        Context.add(
          FileSystem.FileSystem,
          // `FileSystem.make` derives the rest (`exists`, `readFileString`, `stream`...) from these.
          FileSystem.make({
            ...files,
            access: (file, options) => files.access(at(file), options),
            copy: (from, to, options) => files.copy(at(from), at(to), options),
            copyFile: (from, to) => files.copyFile(at(from), at(to)),
            chmod: (file, mode) => files.chmod(at(file), mode),
            chown: (file, uid, gid) => files.chown(at(file), uid, gid),
            link: (from, to) => files.link(at(from), at(to)),
            lstat: file => files.lstat(at(file)),
            makeDirectory: (file, options) => files.makeDirectory(at(file), options),
            open: (file, options) => files.open(at(file), options),
            readDirectory: (file, options) => files.readDirectory(at(file), options),
            readDirectoryEntries: file => files.readDirectoryEntries(at(file)),
            readFile: file => files.readFile(at(file)),
            readLink: file => files.readLink(at(file)),
            realPath: file => files.realPath(at(file)),
            remove: (file, options) => files.remove(at(file), options),
            rename: (from, to) => files.rename(at(from), at(to)),
            stat: file => files.stat(at(file)),
            symlink: (from, to) => files.symlink(from, at(to)),
            truncate: (file, length) => files.truncate(at(file), length),
            utimes: (file, atime, mtime) => files.utimes(at(file), atime, mtime),
            writeFile: (file, data, options) => files.writeFile(at(file), data, options),
          }),
        ),
        Context.add(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make(command =>
            spawner.spawn(command._tag === 'StandardCommand' ? ChildProcess.setCwd(command, at(command.options.cwd ?? '.')) : command),
          ),
        ),
      )
    }),
  )

/**
 * Runs a command file's exported program in this process and answers what a fresh Node start prints and exits with.
 * `tooling/land-queue/test/warm-lander.ts` holds the same few lines: no root may import another's test file, and a package
 * dependency for them would change the lockfile.
 */
export const callProgram = Effect.fnUntraced(function* (program: Effect.Effect<unknown, unknown, NodeServices.NodeServices>, options: CallOptions) {
  const said = { stdout: '', stderr: '' }
  const console: Console.Console = Object.assign(Object.create(globalThis.console), {
    log: (...parts: ReadonlyArray<unknown>) => {
      said.stdout += `${parts.join(' ')}\n`
    },
    error: (...parts: ReadonlyArray<unknown>) => {
      said.stderr += `${parts.join(' ')}\n`
    },
  })
  const services = options.cwd === undefined ? NodeServices.layer : Layer.provideMerge(servicesIn(options.cwd), NodeServices.layer)
  const exit = yield* program.pipe(
    // What `NodeRuntime.runMain` does with a failure.
    Effect.tapCause(cause => (Runtime.getErrorReported(Cause.squash(cause)) ? Effect.logError(cause) : Effect.void)),
    Effect.provide(Layer.merge(services, Stdio.layerTest({ args: Effect.succeed(options.args) }))),
    Effect.provideService(Console.Console, console),
    Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env: options.env ?? {} })),
    Effect.exit,
  )
  const code = yield* Effect.callback<number>(resume => Runtime.defaultTeardown(exit, value => resume(Effect.succeed(value))))

  return { ...said, code }
})

/** `node lander-main.ts <args>` without the Node start. `cwd` names the folder of a command that looks for files relative to its own. */
export const callLander = (args: ReadonlyArray<string>, options: Omit<CallOptions, 'args'> = {}) => callProgram(landerProgram, { ...options, args })

/** `node lander-main.ts <args>` as land-git.sh runs it: one case is enough to prove that the command file starts. */
export const startLander = Effect.fn(function* (args: ReadonlyArray<string>, options: { readonly cwd: string }) {
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const main = path.join(import.meta.dirname, '..', 'src', 'lander-main.ts')
  const child = yield* spawner.spawn(ChildProcess.make('node', [main, ...args], { stdin: 'ignore', cwd: options.cwd }))
  const [stdout, stderr, code] = yield* Effect.all(
    [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
    { concurrency: 'unbounded' },
  )

  return { stdout, stderr, code: Number(code) }
}, Effect.scoped)
