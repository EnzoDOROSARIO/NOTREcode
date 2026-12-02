import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Duration, Effect, FileSystem, Option, Path, Schedule, Schema, Stream } from 'effect'
import { readVibeAccountStatus, vibeProbeEnvironment } from '../src/vibe-account-status.ts'

/**
 * Mistral Vibe's sign-in state, read from its own official `vibe-app-server`: the adapter opens a session in an empty
 * scratch folder, asks `account/read` and — where the account view alone cannot tell a subscription from an API key —
 * `providerAuth/read`, then closes the session without running a turn. The fixture stands where the trusted binary
 * stands, refuses anything a real server would not be handed, and records every line it received, so a test proves what
 * reached the child; no test ever contacts a provider and none reads a Vibe credential file.
 */

/** A distinctive preview a real account view carries: no reading, detail or hint may ever echo it. */
const previewSentinel = '****SENTINELmustnotappear'

const fixture = () => new URL('./fixtures/fake-vibe-app-server.mjs', import.meta.url).pathname

/** Sets variables for one scope and puts them back: the child inherits them, and no later test sees them. */
const withEnvironment = <A, E, R>(entries: ReadonlyArray<readonly [string, string]>, effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const saved = entries.map(([name]) => [name, globalThis.process.env[name]] as const)
      for (const [name, value] of entries) globalThis.process.env[name] = value
      return saved
    }),
    () => effect,
    saved =>
      Effect.sync(() => {
        for (const [name, value] of saved) {
          if (value === undefined) delete globalThis.process.env[name]
          else globalThis.process.env[name] = value
        }
      }),
  )

interface ProbeOptions {
  readonly mode: string
  readonly deadline?: Duration.Input
  /** A binary that is not there, to prove an absent app-server is `unknown`, never a sign-out. */
  readonly binary?: string
  readonly args?: ReadonlyArray<string>
}

/** One line the fixture recorded: the envelope the adapter wrote, as the fixture parsed it. */
const RecordedLine = Schema.Struct({
  jsonrpc: Schema.optionalKey(Schema.String),
  id: Schema.optionalKey(Schema.Number),
  method: Schema.optionalKey(Schema.String),
  params: Schema.optionalKey(Schema.Json),
})
const decodeRecorded = Schema.decodeUnknownOption(Schema.fromJsonString(RecordedLine))

/** Every line the fixture received, in order: what the adapter put on the wire, not what it meant to. */
const received = (fs: FileSystem.FileSystem, log: string) =>
  fs.readFileString(log).pipe(
    Effect.orElseSucceed(() => ''),
    Effect.map(text =>
      text
        .split('\n')
        .filter(line => line.trim() !== '')
        .flatMap(line => Option.toArray(decodeRecorded(line))),
    ),
  )

/** The real adapter over the real spawner, against the fixture, in a fresh profile and scratch folder per call. */
const probe = (options: ProbeOptions) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-vibe-probe-' }).pipe(Effect.orDie)
    const profileDir = path.join(root, 'profile')
    const cwd = path.join(root, 'scratch')
    yield* fs.makeDirectory(profileDir).pipe(Effect.orDie)
    yield* fs.makeDirectory(cwd).pipe(Effect.orDie)
    const log = path.join(root, 'received.jsonl')
    // The fixture refuses an ambient API key, a foreign Vibe home, and a session that asks for a turn: an answer proves
    // the adapter pinned all three, and the saved key is restored when the scope closes.
    return yield* withEnvironment(
      [
        ['FAKE_VIBE_MODE', options.mode],
        ['FAKE_VIBE_EXPECT_HOME', profileDir],
        ['FAKE_VIBE_LOG', log],
        ['FAKE_VIBE_PREVIEW', previewSentinel],
        ['MISTRAL_API_KEY', 'ambient-key-must-not-reach-the-vibe-app-server'],
      ],
      Effect.gen(function* () {
        const reading = yield* readVibeAccountStatus({
          spawner,
          binary: options.binary ?? globalThis.process.execPath,
          args: options.args ?? [fixture()],
          profileDir,
          cwd,
          deadline: options.deadline ?? '10 seconds',
        })
        return { reading, lines: yield* received(fs, log), cwd, profileDir }
      }),
    )
  }).pipe(Effect.scoped)

const run = (options: ProbeOptions) => probe(options).pipe(Effect.provide(NodeServices.layer))

/**
 * Every live process this test process started that runs the fixture: a probe that ended leaves none behind. Keyed on the
 * parent, so a concurrent run of the same fixture in another process never counts.
 */
const fixtureChildren = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const handle = yield* spawner.spawn(ChildProcess.make('ps', ['-A', '-o', 'pid=,ppid=,args='], { stdin: 'ignore' }))
  const [code, out] = yield* Effect.all([handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout))], {
    concurrency: 'unbounded',
  })
  if (Number(code) !== 0) return yield* Effect.die(`ps exited ${code}`)
  return out
    .split('\n')
    .filter(line => line.includes('fake-vibe-app-server.mjs'))
    .filter(line => line.trim().split(/\s+/)[1] === String(globalThis.process.pid))
}).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie)

/** Real-clock wait for a claim about the process table (10 ms apart, 5 s cap): the assertion waits for the claim. */
const eventually = <A>(read: Effect.Effect<A>, done: (value: A) => boolean, claim: string) =>
  read.pipe(
    Effect.repeat({ until: done, schedule: Schedule.spaced(Duration.millis(10)) }),
    Effect.timeoutOption(Duration.seconds(5)),
    Effect.flatMap(result => (Option.isSome(result) ? Effect.succeed(result.value) : Effect.sync(() => assert.fail(claim)))),
  )

describe("the Vibe app-server's own read", () => {
  it('pins the profile, forces the CLI OIDC sign-in and clears the API key that would outrank it', () => {
    assert.deepStrictEqual(vibeProbeEnvironment('/p/vibe'), {
      VIBE_HOME: '/p/vibe',
      VIBE_CLI_OIDC_ENABLED: '1',
      MISTRAL_API_KEY: null,
    })
  })
})

describe('a subscription sign-in, and the account views that are not one', () => {
  it.live('reads `initialized`, a session, `account/read` and `providerAuth/read` in order, and no turn', () =>
    Effect.gen(function* () {
      const { reading, lines, cwd, profileDir } = yield* run({ mode: 'oidc' })
      assert.strictEqual(reading.state, 'authenticated', 'the fixture refuses an ambient key, a foreign home or a turn')
      assert.strictEqual(reading.method, 'vibe-oidc')
      assert.notInclude(JSON.stringify(reading), 'SENTINEL', 'no key preview and no identity text ever leaves the read')
      // The wire, exactly: initialize, its acknowledgement, the session, the two reads, then the close.
      assert.deepStrictEqual(
        lines.map(line => line.method),
        ['initialize', 'initialized', 'session/start', 'account/read', 'providerAuth/read', 'session/stop'],
      )
      const [initialize, acknowledge, start, account, providerAuth, stop] = lines
      assert.deepStrictEqual(initialize?.params, { client_info: { name: 'maocode', version: '0.1.0' }, capabilities: {} })
      assert.strictEqual(initialize?.id, 1)
      assert.strictEqual(acknowledge?.id, undefined, 'the acknowledgement is a notification, not a request')
      assert.deepStrictEqual(start?.params, { agent_config: { cwd }, history_limit: 1 })
      assert.deepStrictEqual(account?.params, { session_id: 'session-1' })
      assert.deepStrictEqual(providerAuth?.params, { session_id: 'session-1' })
      assert.deepStrictEqual(stop?.params, { session_id: 'session-1' })
      assert.isFalse(
        lines.some(line => (line.method ?? '').startsWith('turn/')),
        'reading a sign-in runs no turn',
      )
      // Nothing of the profile but its home variable: the key is gone, not inherited.
      assert.strictEqual(profileDir, vibeProbeEnvironment(profileDir).VIBE_HOME)
      yield* eventually(fixtureChildren, children => children.length === 0, 'the app-server process outlived the read')
    }),
  )

  it.live('reports a profile whose account view says ready but whose sign-in is an API key, naming the browser sign-in', () =>
    Effect.gen(function* () {
      const { reading, lines } = yield* run({ mode: 'api-key' })
      assert.strictEqual(reading.state, 'unknown', 'ready alone is not evidence that the subscription is signed in')
      assert.strictEqual(reading.method, 'api-key')
      assert.match(reading.detail, /accounts\.login/, 'the answer names the next step')
      assert.include(reading.detail, 'browser')
      assert.notInclude(JSON.stringify(reading), 'SENTINEL')
      assert.include(
        lines.map(line => line.method),
        'providerAuth/read',
      )
    }),
  )

  it.live('treats an account view that names no key and no subscription plan as signed out only with positive evidence', () =>
    Effect.gen(function* () {
      const { reading } = yield* run({ mode: 'signed-out' })
      assert.strictEqual(reading.state, 'unauthenticated')
      assert.strictEqual(reading.method, null)
      assert.match(reading.detail, /accounts\.login/)
      assert.notInclude(JSON.stringify(reading), 'SENTINEL')
    }),
  )

  it.live('reports a refused sign-in as signed out, with the sign-in to run again', () =>
    Effect.gen(function* () {
      const { reading } = yield* run({ mode: 'unauthorized' })
      assert.strictEqual(reading.state, 'unauthenticated')
      assert.match(reading.detail, /accounts\.login/)
    }),
  )

  it.live('keeps a Vibe account whose CLI holds an OIDC sign-in the account view does not name at unknown, not signed out', () =>
    Effect.gen(function* () {
      const { reading } = yield* run({ mode: 'oidc-not-in-account-view' })
      assert.strictEqual(reading.state, 'unknown', 'an OIDC sign-in the account view did not use is ambiguous, not a sign-out')
      assert.strictEqual(reading.method, 'vibe-oidc')
    }),
  )

  it.live('keeps an account service that answered `unavailable` at unknown, so a flaky read never signs the account out', () =>
    Effect.gen(function* () {
      const { reading } = yield* run({ mode: 'unavailable' })
      assert.strictEqual(reading.state, 'unknown')
      assert.match(reading.detail, /accounts\.status/)
    }),
  )
})

describe('what the read refuses to guess', () => {
  it.live('an older app-server is unknown, with the upgrade that makes the read possible', () =>
    Effect.gen(function* () {
      const { reading, lines } = yield* run({ mode: 'old-version' })
      assert.strictEqual(reading.state, 'unknown')
      assert.match(reading.detail, /3\.0\.9/)
      assert.match(reading.detail, /upgrade/i)
      assert.deepStrictEqual(
        lines.map(line => line.method),
        ['initialize'],
        'an unsupported server is not opened as a session',
      )
    }),
  )

  it.live('an answer this read does not support is unknown, with the upgrade or sign-in to try', () =>
    Effect.gen(function* () {
      const { reading } = yield* run({ mode: 'malformed' })
      assert.strictEqual(reading.state, 'unknown')
      assert.match(reading.detail, /3\.1\.5/)
    }),
  )

  it.live('an answer past the line cap is dropped, never kept, and reported as unsupported', () =>
    Effect.gen(function* () {
      const { reading } = yield* run({ mode: 'oversized' })
      assert.strictEqual(reading.state, 'unknown')
      assert.match(reading.detail, /longer than/)
    }),
  )

  it.live('a server that never answers ends at the deadline, as unknown, and leaves no process', () =>
    Effect.gen(function* () {
      const { reading } = yield* run({ mode: 'silent', deadline: '400 millis' })
      assert.strictEqual(reading.state, 'unknown')
      assert.match(reading.detail, /did not answer within/)
      yield* eventually(fixtureChildren, children => children.length === 0, 'the silent app-server outlived the deadline')
    }),
  )

  it.live('an absent app-server is unknown with the install that unblocks it, never a sign-out', () =>
    Effect.gen(function* () {
      const { reading } = yield* run({ mode: 'oidc', binary: '/nonexistent/vibe-app-server', args: [] })
      assert.strictEqual(reading.state, 'unknown')
      assert.match(reading.detail, /3\.1\.5/)
      assert.match(reading.detail, /install/i)
    }),
  )

  it.live('an app-server that never acknowledges `initialize` is never sent a session, and ends at the deadline', () =>
    Effect.gen(function* () {
      const { reading, lines } = yield* run({ mode: 'no-acknowledgement', deadline: '400 millis' })
      assert.strictEqual(reading.state, 'unknown')
      assert.deepStrictEqual(
        lines.map(line => line.method),
        ['initialize'],
        'a server that is not ready is not opened as a session',
      )
    }),
  )
})
