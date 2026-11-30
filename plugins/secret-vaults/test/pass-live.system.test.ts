import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { findOnPath } from '@maocode/secret-stores'
import { Duration, Effect, FileSystem, Option, Path, Stream, type Scope } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * The real `pass` backend, live: the SEC4 row of the verification ledger, whose other rows still run against fake CLIs.
 * This only file spawns the actual programs, so it is opt-in (`MAOCODE_PASS_LIVE=1`) and skips with the reason
 * otherwise. Everything it touches is this run's: a scratch `GNUPGHOME` holding one throwaway key with no passphrase, a
 * scratch `PASSWORD_STORE_DIR` holding one throwaway entry, and the gpg-agent those spawn, killed on the way out. The
 * person's own password store, keyring and gpg settings are never read or changed.
 */
const optedIn = globalThis.process.env['MAOCODE_PASS_LIVE'] === '1'

/** The programs this proof spawns for real; a missing one names itself in the skip reason instead of failing. */
const missing = await Effect.runPromise(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const absent: Array<string> = []
    for (const binary of ['pass', 'gpg', 'gpg-connect-agent']) {
      const found = yield* findOnPath({ fs, path }, { binary, searchPath: globalThis.process.env['PATH'] ?? '', platform: globalThis.process.platform })
      if (Option.isNone(found)) absent.push(binary)
    }
    return absent
  }).pipe(Effect.provide(NodeServices.layer)),
)

const absent =
  globalThis.process.platform === 'win32'
    ? 'pass has no Windows build: this proof runs on Linux or macOS'
    : missing.length > 0
      ? `this proof spawns the real vault: ${missing.join(', ')} is not on PATH (install pass and gnupg, then rerun)`
      : optedIn
        ? false
        : 'this test generates a throwaway GPG key and a real pass store: set MAOCODE_PASS_LIVE=1 to run it'

/** The value this run seeds: generated per run, so neither an entry nor a decrypted blob can match an earlier run's. */
const value = `sk-pass-live-${globalThis.crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`

/** The entry under `maocode/` this run seeds: `names[alias]` is appended to that folder by the backend. */
const entry = 'anthropic'

/** One child's answer: the exit code plus both streams, so a failure names the program and what it said. */
interface Answer {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

const collect = (stream: Stream.Stream<Uint8Array, unknown>) =>
  stream.pipe(
    Stream.decodeText(),
    Stream.runFold(
      () => '',
      (text, chunk) => text + chunk,
    ),
  )

/**
 * Runs one real program with a fixture's environment. The value only ever reaches a child on its stdin, never in this
 * process's argv, and the output is bounded by a deadline rather than by the test's own timeout.
 */
const run = (options: {
  readonly binary: string
  readonly args: ReadonlyArray<string>
  readonly env: Readonly<Record<string, string>>
  readonly stdin?: string | undefined
}): Effect.Effect<Answer, unknown, ChildProcessSpawner.ChildProcessSpawner> =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const encoder = new TextEncoder()
    const handle = yield* spawner.spawn(
      ChildProcess.make(options.binary, [...options.args], {
        env: options.env,
        stdin: options.stdin === undefined ? 'ignore' : { stream: Stream.make(encoder.encode(options.stdin)) },
        stdout: 'pipe',
        stderr: 'pipe',
        forceKillAfter: '1 second',
      }),
    )
    const [stdout, stderr, exitCode] = yield* Effect.all([collect(handle.stdout), collect(handle.stderr), handle.exitCode], {
      concurrency: 'unbounded',
    })
    return { exitCode: Number(exitCode), stdout, stderr } satisfies Answer
  }).pipe(
    Effect.scoped,
    Effect.timeoutOption(Duration.seconds(30)),
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.die(`${options.binary} did not answer in 30 s`),
        onSome: Effect.succeed,
      }),
    ),
  )

/** One private keyring and password store: a scratch directory, never this person's `~/.password-store` or `~/.gnupg`. */
interface Store {
  readonly root: string
  readonly gnupg: string
  readonly passwordStore: string
  readonly env: Readonly<Record<string, string>>
}

const store: Effect.Effect<Store, unknown, FileSystem.FileSystem | Path.Path | Scope.Scope> = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-pass-live-' })
  const gnupg = path.join(root, 'gnupg')
  // GnuPG refuses a home another user can read, so the mode is set before anything is written into it.
  yield* fs.makeDirectory(gnupg, { recursive: true, mode: 0o700 })
  const passwordStore = path.join(root, 'store')
  yield* fs.makeDirectory(passwordStore, { recursive: true })
  const env = {
    PATH: globalThis.process.env['PATH'] ?? '',
    HOME: root,
    GNUPGHOME: gnupg,
    PASSWORD_STORE_DIR: passwordStore,
  } satisfies Record<string, string>
  return { root, gnupg, passwordStore, env } satisfies Store
})

const die = (message: string) => Effect.die(new Error(message))

/** A program that answered, or the run stops: a fixture step that failed would make every assertion below vacuous. */
const answered = (answer: Answer, what: string) =>
  answer.exitCode === 0 ? Effect.succeed(answer) : die(`${what} exited ${answer.exitCode}: ${answer.stderr.trim()}`)

/**
 * Creates one throwaway key (no passphrase, `never` expires), initializes the store with its fingerprint and inserts one
 * entry through `pass insert`, so the decrypted blob is what the real program wrote, not something this test crafted.
 */
const seed = (created: Store, options: { readonly name: string; readonly secret: string }) =>
  Effect.gen(function* () {
    yield* answered(
      yield* run({
        binary: 'gpg',
        args: ['--batch', '--pinentry-mode', 'loopback', '--passphrase', '', '--quick-generate-key', 'maocode verify throwaway', 'default', 'default', 'never'],
        env: created.env,
      }),
      'gpg --quick-generate-key',
    )
    const listed = yield* answered(yield* run({ binary: 'gpg', args: ['--list-secret-keys', '--with-colons'], env: created.env }), 'gpg --list-secret-keys')
    const fingerprint = listed.stdout
      .split('\n')
      .find(line => line.startsWith('fpr:'))
      ?.split(':')[9]
    if (fingerprint === undefined || fingerprint.length === 0) return yield* die('gpg listed no key fingerprint')
    yield* answered(yield* run({ binary: 'pass', args: ['init', fingerprint], env: created.env }), 'pass init')
    yield* answered(
      yield* run({
        binary: 'pass',
        args: ['insert', '--multiline', '--force', `maocode/${options.name}`],
        env: created.env,
        stdin: `${options.secret}\n`,
      }),
      `pass insert maocode/${options.name}`,
    )
  })

/**
 * Stops the gpg-agent this run started, in this run's keyring only: the agent outlives the process that spawned it, and
 * `KILLAGENT` is the one command that takes it down. Ignored: a run that never started an agent has nothing to stop.
 */
const stopAgent = (created: Store) =>
  run({ binary: 'gpg-connect-agent', args: ['--homedir', created.gnupg, 'KILLAGENT', '/bye'], env: created.env }).pipe(Effect.ignore)

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>) =>
  // 60 s: a key generation and four `pass` spawns, each bounded at thirty seconds by `run`.
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), 60_000)

describe.skipIf(absent)('the `pass` backend, live', () => {
  live('a private store holds the one entry this run seeded, and a name it never seeded is not found', () =>
    Effect.gen(function* () {
      const created = yield* store
      yield* Effect.gen(function* () {
        yield* seed(created, { name: entry, secret: value })
        const found = yield* answered(yield* run({ binary: 'pass', args: ['show', `maocode/${entry}`], env: created.env }), 'pass show')
        // A boolean, never a string comparison: a failing assertion must not print the value it compared.
        assert.isTrue(found.stdout === `${value}\n`, 'the entry holds exactly the generated value')
        const unknown = yield* run({ binary: 'pass', args: ['show', 'maocode/not-seeded'], env: created.env })
        assert.isTrue(unknown.exitCode !== 0, 'a name this run did not seed is absent from its own store')
        assert.isFalse(unknown.stdout.includes(value), 'an absent entry answers no value')
      }).pipe(Effect.ensuring(stopAgent(created)))
    }),
  )
})
