import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Duration, Effect, Fiber, FileSystem, Option, Path, Redacted, Schedule, Stream } from 'effect'
import { claudeMintShape, mintClaudeToken } from '../src/provision-mint.ts'

/**
 * Minting Claude's long-lived inference token: the only thing that may ever authenticate this adapter is
 * `claude setup-token`, and the only thing it may ever answer with is a `Redacted` value. The fixture stands where the
 * trusted configured `claude` binary stands, so every test here runs the real adapter through the real spawner.
 */

/** The token the fixture prints: a sentinel no log, error, inspect or rendered value may ever carry. */
const tokenSentinel = `${claudeMintShape.tokenPrefix}SENTINELmustnotleak0123456789abcdef`

/** What an inherited shell would hold: each one authenticates the CLI another way, so none may ever reach it. */
const ambientCredentials = [
  ['ANTHROPIC_API_KEY', 'ambient-key-must-not-reach-the-cli'],
  ['ANTHROPIC_AUTH_TOKEN', 'ambient-token-must-not-reach-the-cli'],
  ['CLAUDE_CODE_OAUTH_TOKEN', 'ambient-oauth-must-not-reach-the-cli'],
] as const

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

/**
 * The real adapter over the real spawner, with a fresh pinned configuration directory per call: the fixture refuses
 * anything but the bare `setup-token` argument, the pinned home and a scrubbed environment, so an answer proves all
 * three reached the child.
 */
interface MintOptions {
  readonly mode: string
  readonly deadline?: Duration.Input
  readonly token?: string
  readonly expect?: string
}

function mint(options: MintOptions) {
  return Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const configDir = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-claude-mint-' }).pipe(Effect.orDie), 'claude-pinned')
    yield* fs.makeDirectory(configDir).pipe(Effect.orDie)
    const call = { binary: new URL('./fixtures/fake-setup-token.mjs', import.meta.url).pathname, configDir, spawner }
    return yield* withEnvironment(
      [
        ['FAKE_MINT_MODE', options.mode],
        ['FAKE_MINT_TOKEN', options.token ?? tokenSentinel],
        ['FAKE_MINT_EXPECT_CONFIG_DIR', options.expect ?? configDir],
        ...ambientCredentials,
      ],
      options.deadline === undefined ? mintClaudeToken(call) : mintClaudeToken({ ...call, deadline: options.deadline }),
    )
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
}

/**
 * Every live process this test process started that runs the fixture: a mint cut short leaves nothing here. Keyed on the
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
    .filter(line => line.includes('fake-setup-token.mjs'))
    .filter(line => line.trim().split(/\s+/)[1] === String(globalThis.process.pid))
}).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie)

/**
 * Real-clock wait for a claim about the process table (10 ms apart, 5 s cap): a killed child disappears a moment after
 * the signal, so the assertion waits for the claim rather than for a sleep. A claim that never holds is an assertion
 * failure that names it.
 */
const eventually = <A>(read: Effect.Effect<A>, done: (value: A) => boolean, claim: string) =>
  read.pipe(
    Effect.repeat({ until: done, schedule: Schedule.spaced(Duration.millis(10)) }),
    Effect.timeoutOption(Duration.seconds(5)),
    Effect.flatMap(result => (Option.isSome(result) ? Effect.succeed(result.value) : Effect.sync(() => assert.fail(claim)))),
  )

describe('a CLI token is minted only by `claude setup-token`, and only ever travels as Redacted', () => {
  it('reads the shape the documented Claude Code release prints, and no other', () => {
    // Sanitized shape note, recorded instead of a real token: Claude Code 2.1.299's `setup-token` prints one long-lived
    // OAuth token — the prefix below plus 32 or more base64url characters — alone on its line, after the browser
    // approval, and stores it nowhere. An Anthropic API key is a different credential with a different shape, and this
    // adapter must never read one as the token.
    assert.strictEqual(claudeMintShape.cliVersion, '2.1.299')
    assert.isTrue(claudeMintShape.token.test(tokenSentinel))
    assert.isFalse(claudeMintShape.token.test(`${claudeMintShape.tokenPrefix}cut`))
    assert.isFalse(claudeMintShape.token.test(`sk-ant-api03-${'a'.repeat(40)}`))
  })

  it.live('runs `setup-token` under the pinned home with the ambient credentials scrubbed, and answers a redacted value', () =>
    Effect.gen(function* () {
      const token = yield* mint({ mode: 'ok' })
      // The fixture refuses a different argument list (exit 9), a different home (exit 8) or an inherited credential
      // (exit 7), so reaching this line is the assertion for those three.
      assert.strictEqual(Redacted.value(token), tokenSentinel)
      assert.notInclude(String(token), 'SENTINELmustnotleak')
      assert.notInclude(JSON.stringify(token), 'SENTINELmustnotleak')
    }),
  )

  it.live('proves the fixture checks bite: a home the adapter was not told to use is refused, not minted', () =>
    Effect.gen(function* () {
      const error = yield* mint({ mode: 'ok', expect: '/nonexistent/pinned-home' }).pipe(Effect.flip)
      assert.strictEqual(error.reason, 'nonzero')
    }),
  )

  it.live('refuses two complete tokens instead of choosing one', () =>
    Effect.gen(function* () {
      const error = yield* mint({ mode: 'two-tokens' }).pipe(Effect.flip)
      assert.strictEqual(error.reason, 'ambiguous')
      assert.notInclude(error.message, 'SENTINELmustnotleak')
      assert.notInclude(error.hint, 'SENTINELmustnotleak')
    }),
  )

  it.live('refuses a token cut short, and a clean exit that printed none', () =>
    Effect.gen(function* () {
      const partial = yield* mint({ mode: 'partial' }).pipe(Effect.flip)
      assert.strictEqual(partial.reason, 'unreadable')
      const absent = yield* mint({ mode: 'no-token' }).pipe(Effect.flip)
      assert.strictEqual(absent.reason, 'unreadable')
    }),
  )

  it.live('never turns the CLI output into the error, and names the terminal step instead', () =>
    Effect.gen(function* () {
      const error = yield* mint({ mode: 'nonzero' }).pipe(Effect.flip)
      assert.strictEqual(error.reason, 'nonzero')
      assert.notInclude(error.message, 'not signed in')
      assert.notInclude(error.hint, 'not signed in')
      // The recovery path is the command a person runs, not a dead end.
      assert.include(error.hint, 'claude setup-token')
    }),
  )

  it.live('refuses output past its 64 KiB bound instead of keeping it', () =>
    Effect.gen(function* () {
      const error = yield* mint({ mode: 'oversized' }).pipe(Effect.flip)
      assert.strictEqual(error.reason, 'oversized')
    }),
  )

  it.live(
    'kills a CLI that never answers at its deadline, and leaves no process behind',
    () =>
      Effect.gen(function* () {
        const error = yield* mint({ mode: 'hang', deadline: '200 millis' }).pipe(Effect.flip)
        assert.strictEqual(error.reason, 'timed-out')
        yield* eventually(fixtureChildren, rows => rows.length === 0, 'the CLI outlived the mint deadline')
      }),
    // The fixture answers a signal, not the clock: this block covers spawning `node`, `ps` and the kill.
    15_000,
  )

  it.live(
    'kills the CLI when the mint is interrupted, and leaves no process behind',
    () =>
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(mint({ mode: 'hang', deadline: '60 seconds' }))
        yield* eventually(fixtureChildren, rows => rows.length > 0, 'the CLI never started')
        yield* Fiber.interrupt(fiber)
        yield* eventually(fixtureChildren, rows => rows.length === 0, 'the CLI outlived the interrupt')
      }),
    15_000,
  )
})
