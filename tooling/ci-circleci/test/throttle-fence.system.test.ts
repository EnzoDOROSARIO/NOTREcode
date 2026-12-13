import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, Fiber, FileSystem, Layer, Option, Path, Ref, Schedule, Schema, Stream } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { insightsRunsRequest, pipelineRunRequest, ThrottleState } from '../throttle.ts'

/**
 * One host, one spend: `tooling/ci-circleci/throttle.ts` starts at most one CircleCI pipeline for `main`, and this file
 * proves the fence around that spend with two real throttle processes on one scratch state path, talking to a real
 * loopback CircleCI stand-in.
 *
 * Four ways the old tool spent twice: two processes read "no earlier trigger" before either wrote its receipt; an unread
 * budget fell back to the whole plan and started a run anyway; a POST whose reply never arrived left no record, so the
 * next tick started a second pipeline for the same SHA; and a pending state could only be cleared by deleting it. The
 * stand-in answers Insights, the pipeline trigger and "Get a pipeline by ID" (the v2 shape in CircleCI's openapi.yml:
 * `project_slug`, `created_at`, `state`, `vcs.branch`, `vcs.revision`) so no request leaves this machine and no token is
 * real.
 */

const root = new URL('../../../', import.meta.url).pathname
const script = `${root}tooling/ci-circleci/throttle.ts`
const PROJECT_SLUG = 'circleci/aaaa/bbbb'
const DEFINITION_ID = 'definition-1'
const PIPELINE_ID = '5034460f-c7c4-4c43-9457-de07e2029e7b'
const TOKEN = 'test-token'
/** What CircleCI reports it checked out: never assumed to equal the SHA observed before the POST. */
const REVISION = 'c'.repeat(40)
const encoder = new TextEncoder()

/** The two instants a reconcile compares: the attempt was made first, the pipeline CircleCI reports was created after it. */
const ATTEMPTED_AT = '2026-12-02T10:00:00.000Z'
const CREATED_AT = '2026-12-02T10:05:00.000Z'

/** The two routes the stand-in answers besides the pipeline evidence, taken from the request builders so they cannot drift. */
const postPath = new URL(pipelineRunRequest({ projectSlug: PROJECT_SLUG, definitionId: DEFINITION_ID, branch: 'main' }).url).pathname
const insightsPath = new URL(insightsRunsRequest({ projectSlug: PROJECT_SLUG, workflowName: 'ci' }).url).pathname

interface WireOptions {
  /** What Insights answers: this period's spend, or a refusal, or nothing at all. */
  readonly insights?: 'ok' | 'refused' | 'hang'
  /** What the trigger answers after recording the POST: a pipeline, a refusal, or a reply that never completes. */
  readonly post?: 'accepted' | 'refused' | 'disconnected'
  /** How long the trigger keeps the request open: two racing processes overlap only inside this window. */
  readonly postDelayMs?: number
  /** The evidence "Get a pipeline by ID" answers for one id. */
  readonly pipeline?: (id: string) => { readonly status: number; readonly body: string }
}

/** The stand-in's state: the requests it saw, and the most it ever ran at once. */
const wire = (options: WireOptions) =>
  Effect.gen(function* () {
    const posts = yield* Ref.make(0)
    const insightsReads = yield* Ref.make(0)
    const pipelineReads = yield* Ref.make<ReadonlyArray<string>>([])
    const concurrency = yield* Ref.make({ inside: 0, peak: 0 })
    const context = yield* Layer.build(NodeHttpServer.layerTest)
    const url = yield* Effect.gen(function* () {
      yield* HttpServer.serveEffect(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          const path = new URL(request.url, 'http://circleci.local').pathname
          if (request.method === 'POST' && path === postPath) {
            yield* Ref.update(posts, count => count + 1)
            yield* Ref.update(concurrency, counts => {
              const inside = counts.inside + 1
              return { inside, peak: Math.max(counts.peak, inside) }
            })
            return yield* Effect.gen(function* () {
              // oxlint-disable-next-line notrecode/no-wall-clock-in-tests -- the stand-in's own latency is what overlaps the two ticks; the test waits on the POST count, not this sleep
              if (options.postDelayMs !== undefined) yield* Effect.sleep(`${options.postDelayMs} millis`)

              const mode = options.post ?? 'accepted'
              if (mode === 'refused') return HttpServerResponse.text('{"message":"nope"}', { status: 422, contentType: 'application/json' })
              /**
               * The accepted trigger whose reply never arrives: the status line and one body byte go out, then the stream
               * fails and the adapter resets the connection, which is what the client sees as an answer it cannot read.
               */
              if (mode === 'disconnected')
                return HttpServerResponse.stream(
                  Stream.make(encoder.encode('{"id":')).pipe(Stream.concat(Stream.fail(new Error('the accepted reply never arrived')))),
                )
              return HttpServerResponse.jsonUnsafe({ id: PIPELINE_ID, number: 645 }, { contentType: 'application/json' })
            }).pipe(Effect.onExit(() => Ref.update(concurrency, counts => ({ ...counts, inside: counts.inside - 1 }))))
          }
          if (request.method === 'GET' && path === insightsPath) {
            yield* Ref.update(insightsReads, count => count + 1)
            const mode = options.insights ?? 'ok'
            if (mode === 'refused') return HttpServerResponse.text('{"message":"Insights is down"}', { status: 500, contentType: 'application/json' })
            // The read's own timeout is 20 s; an interruptible sleep lets the stand-in close at once when the case ends.
            if (mode === 'hang') {
              // oxlint-disable-next-line notrecode/no-wall-clock-in-tests -- an Insights request that never answers: the product's own 20 s timeout is the wait this case proves
              yield* Effect.interruptible(Effect.sleep('25 seconds'))
              return HttpServerResponse.text('{"message":"late"}', { status: 500, contentType: 'application/json' })
            }
            return HttpServerResponse.text(JSON.stringify({ items: [], next_page_token: null }), { contentType: 'application/json' })
          }
          if (request.method === 'GET' && path.startsWith('/api/v2/pipeline/')) {
            const id = decodeURIComponent(path.slice('/api/v2/pipeline/'.length))
            yield* Ref.update(pipelineReads, ids => [...ids, id])
            const evidence = options.pipeline?.(id) ?? {
              status: 200,
              body: JSON.stringify({
                id,
                project_slug: PROJECT_SLUG,
                created_at: CREATED_AT,
                state: 'created',
                vcs: { branch: 'main', revision: REVISION },
              }),
            }
            return HttpServerResponse.text(evidence.body, { status: evidence.status, contentType: 'application/json' })
          }

          return HttpServerResponse.text('{"message":"not found"}', { status: 404, contentType: 'application/json' })
        }),
      )
      return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
    }).pipe(Effect.provideContext(context))

    return { url, posts, insightsReads, pipelineReads, concurrency }
  })

const run = (input: { readonly args: ReadonlyArray<string>; readonly env: Record<string, string> }) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const handle = yield* spawner.spawn(
      ChildProcess.make(process.execPath, [script, ...input.args], { cwd: root, stdin: 'ignore', extendEnv: false, env: input.env }),
    )
    const [code, stdout, stderr] = yield* Effect.all(
      [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))],
      { concurrency: 'unbounded' },
    )

    return { code: Number(code), stdout, stderr }
  })

const git = (input: { readonly cwd: string; readonly args: ReadonlyArray<string>; readonly env: Record<string, string> }) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const handle = yield* spawner.spawn(ChildProcess.make('git', input.args, { cwd: input.cwd, stdin: 'ignore', extendEnv: false, env: input.env }))
    const [code, stdout, stderr] = yield* Effect.all(
      [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))],
      { concurrency: 'unbounded' },
    )

    if (Number(code) !== 0) throw new Error(`git ${input.args.join(' ')} failed: ${stderr}`)
    return stdout
  })

/** A real checkout whose `origin/main` is one commit made at a fixed, old date, and a scratch state path beside it. */
const checkout = () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const dir = yield* fs.makeTempDirectoryScoped()
    const home = path.join(dir, 'home')
    const origin = path.join(dir, 'origin.git')
    const work = path.join(dir, 'work')
    const env = {
      PATH: process.env['PATH'] ?? '',
      HOME: home,
      GIT_AUTHOR_NAME: 'notrecode CI',
      GIT_AUTHOR_EMAIL: 'ci@notrecode.invalid',
      GIT_COMMITTER_NAME: 'notrecode CI',
      GIT_COMMITTER_EMAIL: 'ci@notrecode.invalid',
      GIT_AUTHOR_DATE: '2020-01-01T00:00:00Z',
      GIT_COMMITTER_DATE: '2020-01-01T00:00:00Z',
    }
    yield* fs.makeDirectory(home, { recursive: true })
    yield* fs.makeDirectory(work, { recursive: true })
    yield* git({ cwd: dir, args: ['init', '--bare', '--quiet', origin], env })
    yield* git({ cwd: work, args: ['init', '--quiet'], env })
    yield* git({ cwd: work, args: ['commit', '--allow-empty', '--quiet', '-m', 'test: a landing'], env })
    yield* git({ cwd: work, args: ['remote', 'add', 'origin', origin], env })
    yield* git({ cwd: work, args: ['push', '--quiet', 'origin', 'HEAD:main'], env })
    const main = (yield* git({ cwd: work, args: ['rev-parse', 'HEAD'], env })).trim()

    return { dir, home, work, main, env, stateFile: path.join(dir, 'state.json') }
  })

type Checkout = Effect.Success<ReturnType<typeof checkout>>
type ThrottleWire = Effect.Success<ReturnType<typeof wire>>

/** The `--once` a real tick runs: the numbers are open so the policy rules cannot mask the fence under test. */
const onceArgs = (repository: Checkout) => [
  '--once',
  '--repo',
  repository.work,
  '--state',
  repository.stateFile,
  '--project-slug',
  PROJECT_SLUG,
  '--definition-id',
  DEFINITION_ID,
  '--credits-per-run',
  '250',
  '--min-interval-minutes',
  '0',
  '--debounce-minutes',
  '0',
]

/** The environment one tick gets: the stand-in's base, a placeholder token, and nothing the owner has. */
const envOf = (repository: Checkout, standIn: ThrottleWire) => ({
  PATH: repository.env['PATH'] ?? '',
  HOME: repository.home,
  CIRCLECI_TOKEN: TOKEN,
  CIRCLECI_API_BASE: standIn.url,
})

/** The state file's own shape, so a seeded receipt is checked by the type the tool writes rather than by a bag. */
type StateFile = typeof ThrottleState.Type

const decodeState = Schema.decodeUnknownOption(Schema.fromJsonString(ThrottleState))

const stateOf = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const text = yield* fs.readFileString(file)

    const decoded = decodeState(text)
    if (Option.isNone(decoded)) throw new Error(`the state file is not what the tool writes: ${text}`)
    return decoded.value
  })

const stateOn = (file: string, state: StateFile) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    yield* fs.writeFileString(file, JSON.stringify(state))
  })

/** A state the old tool could leave and a process died on: the marker alone records that a trigger may have spent. */
const pendingState = (input: { readonly sha: string; readonly at: string }): StateFile => ({
  lastTriggered: null,
  day: '',
  runsToday: 0,
  inFlight: { sha: input.sha, at: input.at, state: 'in-flight' },
})

describe('the CircleCI throttle fence', () => {
  it.live(
    'refuses to spend on an unread budget and says the read is retryable',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const repository = yield* checkout()
          const standIn = yield* wire({ insights: 'refused' })
          const tick = yield* run({ args: onceArgs(repository), env: envOf(repository, standIn) })
          assert.strictEqual(tick.code, 0, tick.stderr)
          assert.include(tick.stdout, 'no run:')
          assert.include(tick.stdout, 'unread budget')
          assert.include(tick.stdout, 'retryable')
          assert.strictEqual(yield* Ref.get(standIn.posts), 0, 'an unread plan cannot pay for a run, so none is started')
          const fs = yield* FileSystem.FileSystem
          assert.isFalse(yield* fs.exists(repository.stateFile), 'a refused read leaves the receipt exactly as it was')
          assert.notInclude(`${tick.stdout}${tick.stderr}`, TOKEN, 'the token is a header, never a printed value')
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    20_000,
  )

  it.live(
    'serializes two racing ticks into one POST, and a concurrent reader never sees half a receipt',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const repository = yield* checkout()
          const standIn = yield* wire({ postDelayMs: 300 })
          // The reader is unrelated to the decision: it only ever reads, and every version it can catch must decode.
          const torn = yield* Ref.make<ReadonlyArray<string>>([])
          const snapshots = yield* Ref.make(0)
          const done = yield* Deferred.make<void>()
          const reader = yield* Effect.forkChild(
            Effect.gen(function* () {
              yield* Effect.gen(function* () {
                const exists = yield* fs.exists(repository.stateFile)
                const text = exists ? yield* fs.readFileString(repository.stateFile).pipe(Effect.orElseSucceed(() => '')) : ''
                if (text !== '' && Option.isNone(decodeState(text))) yield* Ref.update(torn, seen => [...seen, text])
                yield* Ref.update(snapshots, count => count + 1)
              }).pipe(Effect.repeat(Schedule.spaced('2 millis')), Effect.raceFirst(Deferred.await(done)))
            }),
          )
          const ticks = yield* Effect.forEach(['a', 'b'], () => run({ args: onceArgs(repository), env: envOf(repository, standIn) }), {
            concurrency: 2,
          })
          yield* Deferred.succeed(done, undefined)
          yield* Fiber.join(reader)
          for (const tick of ticks) {
            assert.strictEqual(tick.code, 0, tick.stderr)
            assert.notInclude(`${tick.stdout}${tick.stderr}`, TOKEN)
          }
          assert.strictEqual(yield* Ref.get(standIn.posts), 1, 'the lock is held across the state read, the decision and the POST')
          assert.strictEqual((yield* Ref.get(standIn.concurrency)).peak, 1, 'two triggers never run at once')
          const state = yield* stateOf(repository.stateFile)
          assert.strictEqual(state.runsToday, 1, 'the day count matches the one pipeline that spent')
          assert.strictEqual(state.lastTriggered?.sha, repository.main)
          assert.isTrue((yield* Ref.get(snapshots)) > 0, 'the concurrent reader observed the file')
          assert.isEmpty(yield* Ref.get(torn), 'a reader sees the old receipt or the new one, never a torn JSON document')
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'keeps the in-flight marker when the POST was accepted but its reply never arrived',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const repository = yield* checkout()
          const standIn = yield* wire({ post: 'disconnected' })
          const tick = yield* run({ args: onceArgs(repository), env: envOf(repository, standIn) })
          assert.strictEqual(tick.code, 1, 'an unreadable acceptance is reported, never swallowed')
          assert.include(`${tick.stdout}${tick.stderr}`, '--reconcile-pipeline', 'the failure names the one way out')
          const state = yield* stateOf(repository.stateFile)
          assert.isDefined(state.inFlight, 'the accepted trigger is on record before the next tick can spend again')
          assert.strictEqual(state.inFlight?.sha, repository.main)
          assert.strictEqual(state.runsToday, 0, 'an unconfirmed trigger is not counted as a tested run')
          const restart = yield* run({ args: onceArgs(repository), env: envOf(repository, standIn) })
          assert.strictEqual(restart.code, 0, restart.stderr)
          assert.include(restart.stdout, 'no run: pending:')
          assert.include(restart.stdout, '--reconcile-pipeline')
          assert.strictEqual(yield* Ref.get(standIn.posts), 1, 'a restart holds instead of spending on the same SHA again')
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    20_000,
  )

  it.live(
    'records the pipeline a person reconciles, once, with the revision CircleCI reports',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const repository = yield* checkout()
          yield* stateOn(repository.stateFile, pendingState({ sha: repository.main, at: ATTEMPTED_AT }))
          const standIn = yield* wire({})
          const reconcileArgs = [
            '--reconcile-pipeline',
            PIPELINE_ID,
            '--state',
            repository.stateFile,
            '--project-slug',
            PROJECT_SLUG,
            '--definition-id',
            DEFINITION_ID,
          ]
          const first = yield* run({ args: reconcileArgs, env: envOf(repository, standIn) })
          assert.strictEqual(first.code, 0, first.stderr)
          assert.include(first.stdout, `reconciled pipeline ${PIPELINE_ID}`)
          assert.include(first.stdout, 'counted once')
          assert.deepStrictEqual(yield* Ref.get(standIn.pipelineReads), [PIPELINE_ID], 'the evidence is read with the token, once')
          assert.strictEqual(yield* Ref.get(standIn.posts), 0, 'a reconcile never starts a pipeline')
          const state = yield* stateOf(repository.stateFile)
          assert.isUndefined(state.inFlight, 'evidence cleared the marker')
          assert.strictEqual(state.lastTriggered?.sha, REVISION, 'the reported revision, not the SHA observed before the POST')
          assert.strictEqual(state.lastReconciled?.pipelineId, PIPELINE_ID, 'the accepted id is on record')
          assert.strictEqual(state.lastReconciled?.revision, REVISION)
          assert.strictEqual(state.runsToday, 1)
          const again = yield* run({ args: reconcileArgs, env: envOf(repository, standIn) })
          assert.strictEqual(again.code, 0, again.stderr)
          assert.include(again.stdout, 'nothing to reconcile')
          const unchanged = yield* stateOf(repository.stateFile)
          assert.strictEqual(unchanged.runsToday, 1, 'the same evidence is counted once, never twice')
          assert.deepStrictEqual(unchanged.lastTriggered, state.lastTriggered)
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    20_000,
  )

  it.live(
    'holds a pending trigger whose evidence does not match, instead of recording a guess',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const repository = yield* checkout()
          yield* stateOn(repository.stateFile, pendingState({ sha: repository.main, at: ATTEMPTED_AT }))
          /** One pipeline too old to be this attempt, one on another branch and project: neither is evidence of the trigger. */
          const evidence = (id: string) => ({
            status: 200,
            body: JSON.stringify({
              id,
              project_slug: id === 'too-early' ? PROJECT_SLUG : 'circleci/cccc/dddd',
              created_at: id === 'too-early' ? '2026-12-02T09:00:00.000Z' : CREATED_AT,
              state: 'created',
              vcs: { branch: id === 'too-early' ? 'main' : 'feature/elsewhere', revision: REVISION },
            }),
          })
          const standIn = yield* wire({ pipeline: evidence })
          for (const id of ['too-early', 'other-project']) {
            const attempt = yield* run({
              args: ['--reconcile-pipeline', id, '--state', repository.stateFile, '--project-slug', PROJECT_SLUG],
              env: envOf(repository, standIn),
            })
            assert.strictEqual(attempt.code, 1, `pipeline ${id} is not evidence`)
            assert.include(attempt.stderr, 'is not evidence of the trigger')
            assert.include(attempt.stderr, 'stays held')
            const held = yield* stateOf(repository.stateFile)
            assert.isDefined(held.inFlight, `pipeline ${id} left the marker alone`)
            assert.isNull(held.lastTriggered)
            assert.strictEqual(held.runsToday, 0)
          }
          assert.strictEqual(yield* Ref.get(standIn.posts), 0)
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    20_000,
  )

  it.live(
    'reads a receipt written before the fence, so an upgrade needs no state file deleted',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const repository = yield* checkout()
          // Exactly what the old tool wrote: no marker field at all.
          yield* stateOn(repository.stateFile, { lastTriggered: null, day: '', runsToday: 0 })
          const standIn = yield* wire({})
          const tick = yield* run({ args: onceArgs(repository), env: envOf(repository, standIn) })
          assert.strictEqual(tick.code, 0, tick.stderr)
          assert.include(tick.stdout, 'started pipeline #645')
          const state = yield* stateOf(repository.stateFile)
          assert.isUndefined(state.inFlight)
          assert.strictEqual(state.lastTriggered?.sha, repository.main)
          assert.strictEqual(state.runsToday, 1)
          assert.strictEqual(yield* Ref.get(standIn.posts), 1)
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    20_000,
  )

  it.live(
    'waits out an Insights read that never answers, then starts nothing',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const repository = yield* checkout()
          const standIn = yield* wire({ insights: 'hang' })
          const tick = yield* run({ args: onceArgs(repository), env: envOf(repository, standIn) })
          assert.strictEqual(tick.code, 0, tick.stderr)
          assert.include(tick.stdout, 'unread budget')
          assert.include(tick.stdout, 'did not answer within')
          assert.strictEqual(yield* Ref.get(standIn.posts), 0, 'a read that timed out bought no run')
          assert.isFalse(yield* fs.exists(repository.stateFile))
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    // The read's own timeout is 20 s: the proof spends it rather than a flag that would fork the policy.
    45_000,
  )
})
