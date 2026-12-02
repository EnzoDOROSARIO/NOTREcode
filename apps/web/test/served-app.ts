import { Effect, FileSystem, Option, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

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

/** The bundle the proof serves: `--no-web` would drop the UI, so a passing serve proves the assets rode along. */
export const buildBundle = (outDir: string, cwd: string) =>
  Effect.gen(function* () {
    const child = yield* spawn({ args: [cliBuild, '--no-binaries', '--out-dir', outDir], cwd, env: { HOME: cwd, MAOCODE_HOME: cwd, MAOCODE_OPEN: '0' } })
    yield* child.stdout.pipe(Stream.decodeText, Stream.runDrain, Effect.forkScoped)
    const stderr = yield* child.stderr.pipe(Stream.decodeText, Stream.mkString)
    const code = Number(yield* child.exitCode)
    if (code !== 0) return yield* Effect.die(new Error(`the CLI bundle build exited ${code}: ${stderr}`))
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
