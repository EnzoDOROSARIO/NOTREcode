import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Layer, Option, Path, PlatformError, Schema, Scope } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { probe, type ProbeOptions } from '../probe.ts'

/** The probe runs the official binary and nothing else: filesystem, paths and one child process. */
const platform = NodeServices.layer

/**
 * The stand-in for the official binary: a real child process that reads its task from stdin, prints newline-delimited
 * events on stdout and exits, exactly as `dsh --profile headless --json -` does. It knows only what the probe hands it —
 * its `DSH_HOME`, the `--patch` path and the task — so the session id it reports is a fingerprint of those three. Plain
 * JavaScript with a shebang and Node globals only: no import, no file it reads behind the probe's back.
 */
const fixtureChild = `#!/usr/bin/env node
const argv = process.argv.slice(2)
const home = process.env.DSH_HOME ?? 'no-home'
const patch = argv[argv.indexOf('--patch') + 1] ?? 'no-patch'
const emit = event => process.stdout.write(JSON.stringify(event) + '\\n')
let task = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => (task += chunk))
process.stdin.on('end', () => {
  const name = home.split('/').filter(Boolean).pop() ?? 'no-home'
  const tag = task.trim().split(/\\s+/).pop() ?? 'no-task'
  const sessionId = 'session-fixture-' + name + '-' + tag
  emit({ type: 'session', sessionId, task, patch })
  if (tag === 'no-final') {
    // A failure the runner raises outside a turn: an error event and no final, with payloads the probe must not keep.
    emit({ type: 'error', message: 'FIXTURE-DIAGNOSTIC-PAYLOAD' })
    process.stderr.write('FIXTURE-STDERR-PAYLOAD\\n')
    return
  }
  if (tag === 'aborted') {
    emit({ type: 'text', text: 'FIXTURE-MODEL-OUTPUT' })
    process.exitCode = 3
    return
  }
  emit({ type: 'text', text: 'FIXTURE-MODEL-OUTPUT' })
  emit({ type: 'final', sessionId, reason: { kind: 'completed' }, text: 'FIXTURE-MODEL-OUTPUT' })
})
`

/** The dummy credential reference the probe pins: a placeholder value, never a key. */
const dummyKey = 'probe-dummy-not-a-credential'

/** One test's scratch: a fixture binary, two homes, two working directories and a fake host home. */
interface Scratch {
  readonly homeA: string
  readonly homeB: string
  readonly workA: string
  readonly workB: string
  readonly dsh: string
  readonly hostHome: string
}

const scratchRoot: Effect.Effect<Scratch, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path | Scope.Scope> = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-dsh-route-' })
  const bin = path.join(root, 'bin')
  yield* fs.makeDirectory(bin)
  const dsh = path.join(bin, 'dsh')
  yield* fs.writeFileString(dsh, fixtureChild, { mode: 0o755 })
  const directory = (name: string) =>
    Effect.gen(function* () {
      const where = path.join(root, name)
      yield* fs.makeDirectory(where)

      return where
    })
  const homeA = yield* directory('home-a')
  const homeB = yield* directory('home-b')
  const workA = yield* directory('work-a')
  const workB = yield* directory('work-b')

  return { homeA, homeB, workA, workB, dsh, hostHome: path.join(root, 'host-home') }
})

/** The pinned route a run writes into its own home, read back the way a reviewer would read it. */
const pinsIn = (home: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = path.join(home, 'probe')
    const present = yield* fs.exists(directory)
    if (!present) return []
    const names = yield* fs.readDirectory(directory)
    const patches = names.filter(name => name.endsWith('.yml')).sort()
    return yield* Effect.forEach(patches, name => fs.readFileString(path.join(directory, name)))
  })

const options = (root: Scratch, home: string, work: string, overrides: Partial<ProbeOptions> = {}) => ({
  binary: root.dsh,
  home,
  workDir: work,
  route: { provider: 'deepseek-official', model: 'deepseek-flash' },
  prompt: 'reply with one word probe-a',
  searchPath: globalThis.process.env['PATH'] ?? '',
  hostHome: root.hostHome,
  ...overrides,
})

const run = (input: Parameters<typeof probe>[0]) => probe(input)

describe('the headless route probe', () => {
  it.live('keeps two runs in their own home and their own pin, and only the public verdict leaves the child', () =>
    Effect.gen(function* () {
      const root = yield* scratchRoot
      const first = yield* run(options(root, root.homeA, root.workA))
      const second = yield* run(
        options(root, root.homeB, root.workB, { route: { provider: 'deepseek-official', model: 'deepseek-v4-pro' }, prompt: 'reply with one word probe-b' }),
      )

      if (first.outcome !== 'completed' || second.outcome !== 'completed') return assert.fail(`both runs must complete: ${first.outcome} ${second.outcome}`)

      // The session identity the child reports is its own home and its own task: neither run saw the other's.
      assert.strictEqual(first.sessionId, 'session-fixture-home-a-probe-a')
      assert.strictEqual(second.sessionId, 'session-fixture-home-b-probe-b')
      assert.notStrictEqual(first.sessionId, second.sessionId)

      // Each home holds one patch, pinning that run's route; the other model never appears in it.
      const pinsA = (yield* pinsIn(root.homeA)).join('\n')
      const pinsB = (yield* pinsIn(root.homeB)).join('\n')
      assert.include(pinsA, 'model: deepseek-flash')
      assert.notInclude(pinsA, 'deepseek-v4-pro')
      assert.include(pinsB, 'model: deepseek-v4-pro')
      assert.strictEqual(first.patch.startsWith(root.homeA), true)
      assert.strictEqual(second.patch.startsWith(root.homeB), true)

      // A verdict, not a transcript: no model text, no diagnostic, no credential reference reaches the report.
      for (const report of [first, second]) {
        const serialized = JSON.stringify(report)
        assert.notInclude(serialized, 'FIXTURE-MODEL-OUTPUT')
        assert.notInclude(serialized, 'FIXTURE-STDERR-PAYLOAD')
        assert.notInclude(serialized, dummyKey)
      }
    }).pipe(Effect.provide(platform)),
  )

  it.live('refuses a route the shipped headless profile does not compose, before it starts a child', () =>
    Effect.gen(function* () {
      const root = yield* scratchRoot
      const report = yield* run(options(root, root.homeA, root.workA, { route: { provider: 'deepseek-official', model: 'deepseek-chat' } }))

      assert.strictEqual(report.outcome, 'refused')
      if (report.outcome !== 'refused') return
      assert.strictEqual(report.code, 'unsupported-route')
      // Nothing ran: no patch was written and no session came back.
      assert.deepStrictEqual(yield* pinsIn(root.homeA), [])
      assert.notProperty(report, 'sessionId')
    }).pipe(Effect.provide(platform)),
  )

  it.live('fails a stream that ends without a completed final, and prints no diagnostic payload', () =>
    Effect.gen(function* () {
      const root = yield* scratchRoot
      const report = yield* run(options(root, root.homeA, root.workA, { prompt: 'reply with one word no-final' }))

      assert.strictEqual(report.outcome, 'failed')
      if (report.outcome !== 'failed') return
      assert.strictEqual(report.code, 'final-missing')
      // The session opened before the failure, so it names who ran; the payloads stay behind.
      assert.strictEqual(report.sessionId, 'session-fixture-home-a-no-final')
      const serialized = JSON.stringify(report)
      assert.notInclude(serialized, 'FIXTURE-DIAGNOSTIC-PAYLOAD')
      assert.notInclude(serialized, 'FIXTURE-STDERR-PAYLOAD')
    }).pipe(Effect.provide(platform)),
  )

  it.live('refuses a home that is not scratch, and a binary that is not an absolute reviewed path', () =>
    Effect.gen(function* () {
      const root = yield* scratchRoot
      const realHome = yield* run(options(root, root.homeA, root.workA, { home: `${root.hostHome}/.dsh` }))
      const relative = yield* run(options(root, root.homeA, root.workA, { binary: 'dsh' }))

      assert.strictEqual(realHome.outcome, 'refused')
      if (realHome.outcome === 'refused') assert.strictEqual(realHome.code, 'unsafe-home')
      assert.strictEqual(relative.outcome, 'refused')
      if (relative.outcome === 'refused') assert.strictEqual(relative.code, 'unreviewed-binary')
      assert.deepStrictEqual(yield* pinsIn(root.homeA), [])
    }).pipe(Effect.provide(platform)),
  )

  it.live(
    'answers from the official binary, or records the refusal it actually hit — never a claim from the fixture',
    () =>
      Effect.gen(function* () {
        const root = yield* scratchRoot
        const binary = yield* findOnPath('dsh')
        if (binary === undefined) {
          const report = yield* run(options(root, root.homeA, root.workA, { binary: '/nonexistent/dsh' }))
          assert.strictEqual(report.outcome, 'refused')
          if (report.outcome === 'refused') assert.strictEqual(report.code, 'unreviewed-binary')
          return
        }

        // Everything the child can reach is loopback: one Messages endpoint on 127.0.0.1, no proxy, no upstream origin.
        yield* withMessagesEndpoint(received =>
          Effect.gen(function* () {
            const first = yield* run(
              options(root, root.homeA, root.workA, { binary, baseURL: `${received.url}/v1`, apiKeyEnv: 'PROBE_DUMMY_KEY', prompt: 'reply with one word ok' }),
            )
            if (first.outcome !== 'completed') {
              // The install refused before, or during, the run: no route is claimed, and no request reached any origin.
              assert.include(['failed', 'refused'], first.outcome)
              assert.deepStrictEqual(received.calls, [])
              return
            }
            // Everything the first run sent — the turn and the title it asks its own route for — is the pinned model.
            const firstRunCalls = received.calls.slice()
            assert.include(
              firstRunCalls.map(call => call.model),
              'deepseek-flash',
            )
            assert.deepStrictEqual([...new Set(firstRunCalls.map(call => call.model))], ['deepseek-flash'])
            const resumedModel = 'deepseek-v4-pro'
            const resumed = yield* run(
              options(root, root.homeA, root.workA, {
                binary,
                baseURL: `${received.url}/v1`,
                apiKeyEnv: 'PROBE_DUMMY_KEY',
                prompt: 'reply with one word again',
                route: { provider: 'deepseek-official', model: resumedModel },
                sessionId: first.sessionId,
              }),
            )
            if (resumed.outcome !== 'completed') {
              assert.include(['failed', 'refused'], resumed.outcome)
              return assert.deepStrictEqual([...new Set(received.calls.map(call => call.model))], ['deepseek-flash'])
            }
            // The route is proved by the wire, not by the overlay: the second run's requests carry the second pin, and
            // every request of both runs names the same public session identity.
            const resumedCalls = received.calls.slice(firstRunCalls.length)
            assert.include(
              resumedCalls.map(call => call.model),
              resumedModel,
            )
            assert.deepStrictEqual([...new Set(resumedCalls.map(call => call.model))], [resumedModel])
            assert.deepStrictEqual([...new Set(received.calls.map(call => call.apiKey))], [dummyKey])
            assert.deepStrictEqual([...new Set(received.calls.map(call => call.session))], [first.sessionId])
            assert.deepStrictEqual([...new Set(received.calls.map(call => call.path))], ['/v1/messages'])
            assert.strictEqual(resumed.sessionId, first.sessionId)

            // An identity nobody stored, and the same identity from another working directory, both fail.
            const unknown = yield* run(
              options(root, root.homeA, root.workA, {
                binary,
                baseURL: `${received.url}/v1`,
                apiKeyEnv: 'PROBE_DUMMY_KEY',
                prompt: 'reply with one word ok',
                sessionId: 'session-probe-unknown',
              }),
            )
            const elsewhere = yield* run(
              options(root, root.homeA, root.workB, {
                binary,
                baseURL: `${received.url}/v1`,
                apiKeyEnv: 'PROBE_DUMMY_KEY',
                prompt: 'reply with one word ok',
                sessionId: first.sessionId,
              }),
            )
            assert.strictEqual(unknown.outcome, 'failed')
            assert.strictEqual(elsewhere.outcome, 'failed')
          }),
        )
      }).pipe(Effect.provide(platform)),
    // The official binary boots a plugin stack, makes one loopback request and exits, twice, then two refusals: 40 s of
    // process time on a loaded machine, with nothing sleeping.
    40_000,
  )
})

/** The `dsh` a person has installed, found the way a shell finds it: an executable regular file on `PATH`. */
const findOnPath = (command: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const entries = (globalThis.process.env['PATH'] ?? '')
      .split(':')
      .filter(entry => entry.length > 0)
      .slice(0, 256)
    const candidates = entries.map(entry => path.join(entry, command))
    const executable = (candidate: string) =>
      fs.stat(candidate).pipe(
        Effect.map(metadata => metadata.type === 'File' && (Number(metadata.mode) & 0o111) !== 0),
        Effect.orElseSucceed(() => false),
      )
    const present = yield* Effect.forEach(candidates, executable, { concurrency: 'unbounded' })

    const found = candidates[present.findIndex(each => each)]
    return found
  })

const MessageRequest = Schema.Struct({ model: Schema.String })

/** One Messages request the child made: the model it pinned and the public session it named, never its content. */
const withMessagesEndpoint = <A, E, R>(
  use: (endpoint: {
    url: string
    calls: Array<{ path: string; model: string; apiKey: string | undefined; session: string | undefined }>
  }) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const calls: Array<{ path: string; model: string; apiKey: string | undefined; session: string | undefined }> = []
    const handled = (request: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function* () {
        const body = yield* request.json

        const decoded = Option.getOrUndefined(Schema.decodeUnknownOption(MessageRequest)(body))
        if (decoded === undefined) return HttpServerResponse.text('{}', { status: 400 })
        calls.push({
          path: new URL(request.url, 'http://loopback').pathname,
          model: decoded.model,
          apiKey: request.headers['x-api-key'],
          session: request.headers['x-deepseek-harness-session-id'],
        })
        return HttpServerResponse.text(answer(decoded.model), { contentType: 'text/event-stream' })
      })
    const context = yield* Layer.build(NodeHttpServer.layerTest)
    const url = yield* Effect.gen(function* () {
      yield* HttpServer.serveEffect(Effect.flatMap(HttpServerRequest.HttpServerRequest, handled))
      const formatted = yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))

      return formatted
    }).pipe(Effect.provideContext(context))
    return yield* use({ url, calls })
  }).pipe(Effect.scoped)

/** One Anthropic Messages stream with a single text block, as the harness reads them. */
const answer = (model: string) => {
  const events: Array<[string, Schema.Json]> = [
    [
      'message_start',
      {
        type: 'message_start',
        message: {
          id: 'msg-probe',
          type: 'message',
          role: 'assistant',
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      },
    ],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'probe answer' } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 2 } }],
    ['message_stop', { type: 'message_stop' }],
  ]
  return `${events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}`).join('\n\n')}\n\n`
}
