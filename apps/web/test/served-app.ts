import { Cause, Effect, FileSystem, Option, Path, Schedule, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { inject } from 'vitest'

/**
 * A real `mao serve` from a built CLI bundle, for the browser proofs that need the owner's own view: the owner signs in
 * with a `web.login` link minted from the credential the server wrote, so every owner-only operation answers as it does
 * for the person at their own machine (the dev host's static token is a participant, never the owner).
 */

const cliBuild = `${import.meta.dirname}/../../cli/build.ts`

const spawn = (options: { readonly args: ReadonlyArray<string>; readonly cwd: string; readonly env: Readonly<Record<string, string>> }) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    return yield* spawner.spawn(
      ChildProcess.make(globalThis.process.execPath, options.args, {
        cwd: options.cwd,
        env: { ...options.env },
        extendEnv: false,
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
      }),
    )
  })

class BundleStillBuilding extends Schema.TaggedError<BundleStillBuilding>()('BundleStillBuilding', { directory: Schema.String }) {}

/** The build itself; a failure, a defect or an interruption leaves `failed` so the files waiting on it stop at once. */
const buildInto = (run: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const home = path.join(run, 'home')
    yield* fs.makeDirectory(home)
    const child = yield* spawn({
      args: [cliBuild, '--no-binaries', '--out-dir', path.join(run, 'bundle')],
      cwd: home,
      env: { HOME: home, MAOCODE_HOME: home, MAOCODE_OPEN: '0' },
    })
    yield* child.stdout.pipe(Stream.decodeText, Stream.runDrain, Effect.forkScoped)
    const stderr = yield* child.stderr.pipe(Stream.decodeText, Stream.mkString)
    const code = Number(yield* child.exitCode)
    if (code !== 0) return yield* Effect.die(new Error(`the CLI bundle build exited ${code}: ${stderr}`))
    yield* fs.writeFileString(path.join(run, 'ready'), '')
  }).pipe(
    Effect.scoped,
    Effect.onError(cause =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* fs.writeFileString(path.join(run, 'failed'), Cause.pretty(cause))
      }).pipe(Effect.ignore),
    ),
  )

/**
 * The bundle every served proof of this run serves, built once: `--no-web` would drop the UI, so a passing serve proves the
 * assets rode along. Each file used to build its own copy, and every build embeds the web UI behind the one
 * `apps/web/dist` lock (`apps/cli/web-assets.ts`): two files in parallel queued on it, and a loaded machine ran the second
 * past the lock's minute and failed it. The system project's `globalSetup` (`served-bundle-global.ts`) gives the run one
 * directory outside the checkout; the first file to claim its `build` (`mkdir`) builds there, the others wait for its
 * `ready`, or its `failed` with the build's error. A project without that setup builds into this test's own scratch.
 * Returns the directory that holds `mao.mjs`.
 */
export const servedBundle = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const shared = Option.fromNullishOr(inject('servedBundleRun'))
  const run = path.join(Option.isSome(shared) ? shared.value : yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-served-bundle-' }), 'build')
  const bundle = path.join(run, 'bundle')
  const claimed = yield* fs.makeDirectory(run).pipe(
    Effect.as(true),
    Effect.catchIf(
      error => error.reason._tag === 'AlreadyExists',
      () => Effect.succeed(false),
    ),
  )
  if (claimed) {
    yield* buildInto(run)
    return bundle
  }
  const settled = Effect.gen(function* () {
    if (yield* fs.exists(path.join(run, 'failed')))
      return yield* Effect.die(new Error(`the run's CLI bundle build failed in another test file: ${yield* fs.readFileString(path.join(run, 'failed'))}`))
    if (!(yield* fs.exists(path.join(run, 'ready')))) return yield* new BundleStillBuilding({ directory: run })
  })
  // Five minutes bounds a build queued behind other web builds on a loaded machine, inside the proofs' seven-minute budget.
  yield* settled.pipe(
    Effect.retry({ while: error => error._tag === 'BundleStillBuilding', schedule: Schedule.spaced('200 millis'), times: 1500 }),
    Effect.catchTag('BundleStillBuilding', error => Effect.die(new Error(`no test file finished building the run's CLI bundle in ${error.directory}`))),
  )
  return bundle
})

/** `mao serve` prints its address on stdout once bound; stderr is drained so the server never blocks on a pipe. */
export const startServe = (options: { readonly bundle: string; readonly home: string; readonly cwd: string; readonly env: Readonly<Record<string, string>> }) =>
  Effect.gen(function* () {
    const child = yield* spawn({
      args: [options.bundle, 'serve', '--port', '0'],
      cwd: options.cwd,
      env: { ...options.env, HOME: options.home, MAOCODE_HOME: options.home, MAOCODE_OPEN: '0' },
    })
    yield* child.stderr.pipe(Stream.decodeText, Stream.runDrain, Effect.forkScoped)
    const line = yield* child.stdout.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.filter(candidate => candidate.startsWith('http://')),
      Stream.runHead,
    )
    if (Option.isNone(line)) return yield* Effect.die(new Error(`mao serve exited ${yield* child.exitCode} before printing its address`))
    return { child, url: line.value }
  })

/**
 * A one-use login link for the served origin, minted with the owner credential `mao serve` wrote to the scratch home's
 * secrets: the owner at their own machine, where `web.login` is served to that credential.
 */
export const mintOwnerLink = (options: { readonly url: string; readonly home: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const token = (yield* fs.readFileString(path.join(options.home, 'secrets', 'SERVER_OWNER'))).trim()
    const response = yield* Effect.tryPromise(() =>
      fetch(`${options.url}/invoke/web.login`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: '{}',
      }),
    )
    const body = yield* Effect.tryPromise(() => response.text())
    if (response.status !== 200) return yield* Effect.die(new Error(`web.login answered ${response.status}: ${body}`))
    const decoded: unknown = JSON.parse(body)
    if (typeof decoded !== 'object' || decoded === null || !('link' in decoded) || typeof decoded.link !== 'string')
      return yield* Effect.die(new Error(`web.login answered no link: ${body}`))
    return decoded.link
  })
