import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute, defineOperation, definePlugin, type KernelShape, makeKernel, withInvocation } from '@maocode/kernel'
import { projectChecksPlugin } from '@maocode/project-checks'
import type { CheckDefinition } from '@maocode/project-checks/contracts'
import { runsPlugin } from '@maocode/runs'
import { SqlitePlatform } from '@maocode/storage-sqlite'
import { threadsPlugin } from '@maocode/threads'
import { toolsCorePlugin } from '@maocode/tools-core'
import { workspaceJjPlugin } from '@maocode/workspace-jj'
import { Effect, Fiber, FileSystem, Layer, Path, Ref, Schema } from 'effect'
import { type IntegrationQueueOptions, integrationsEnqueue } from '../src/contracts.ts'
import { integrationQueuePlugin } from '../src/index.ts'
import { asThread, collect, database, initRepo, platform, preparedThread } from './harness.ts'

/**
 * The flake advice (`integration-queue.flakeAdvice: 'decide'`): a check that fails in the gate and passes on the isolated
 * rerun is a flake the queue accepts, and the queue puts "flaky or real?" to the `decide.ask` seam and records the answer
 * on the entry it settles. The gate's verdict stands either way: nothing here lands or refuses differently than the rule
 * alone would.
 */

/**
 * A rules judge standing in for `decide.ask`: no model, one deterministic answer per test. It is a real implementation of
 * the seam, loaded instead of `@maocode/decide`, which is why the queue reaches the judge by operation id and depends on
 * no decide package.
 */
const RulesAsk = defineOperation({
  id: 'decide.ask',
  kind: 'mutation',
  description: 'A rules judge: answers what the test told it to, and records the questions it read.',
  input: Schema.Struct({
    question: Schema.String,
    criteria: Schema.String,
    evidence: Schema.optionalKey(Schema.String),
  }),
  output: Schema.Struct({
    /** A `decide.ask` answer is `pass` or `fail`; this judge can also say nothing, which the advice reads as abstain. */
    verdict: Schema.String,
    reason: Schema.String,
    decidedBy: Schema.String,
    model: Schema.NullOr(Schema.String),
    costMicros: Schema.Int,
  }),
})

/** The three fields of one question, as the judge saw them. */
interface Asked {
  readonly question: string
  readonly criteria: string
  readonly evidence: string
}

/** Answers `verdict` with `reason` and appends every question it was handed, so a test can read the wires. */
const rulesJudge = (options: { readonly asked: Ref.Ref<ReadonlyArray<Asked>>; readonly verdict: string; readonly reason: string }) =>
  definePlugin({
    id: 'integration-queue-test-rules-judge',
    version: '0.0.0',
    operations: [RulesAsk],
    setup: Effect.succeed([
      contribute(RulesAsk).impl({
        name: 'rules',
        strength: 'default',
        run: input =>
          Ref.update(options.asked, previous => [...previous, { question: input.question, criteria: input.criteria, evidence: input.evidence ?? '' }]).pipe(
            Effect.as({ verdict: options.verdict, reason: options.reason, decidedBy: 'integration-queue-test/rules-judge', model: null, costMicros: 0 }),
          ),
      }),
    ]),
  })

/** The jj and git identity every spawned command gets: a fresh repository configures none of its own. */
const environment = {
  JJ_USER: 'Maocode Test',
  JJ_EMAIL: 'test@maocode.local',
  GIT_AUTHOR_NAME: 'Maocode Test',
  GIT_AUTHOR_EMAIL: 'test@maocode.local',
  GIT_COMMITTER_NAME: 'Maocode Test',
  GIT_COMMITTER_EMAIL: 'test@maocode.local',
  GIT_ALLOW_PROTOCOL: 'file',
}

/** The absolute path of an installed binary: a spawned command gets one, which keeps these tests fast on Nix. */
const binary = (name: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    for (const directory of (globalThis.process.env.PATH ?? '').split(':')) {
      if (directory.length === 0) continue
      const candidate = path.join(directory, name)
      if (yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false))) return candidate
    }
    return yield* Effect.die(new Error(`${name} is not installed on PATH`))
  }).pipe(Effect.provide(NodeServices.layer))

/**
 * The fixture kernel: the queue's own suite (`boot` in the harness) plus a judge, since the advice is the one thing that
 * needs a `decide.ask` implementation the queue does not ship.
 */
const boot = (
  input: {
    readonly filename: string
    readonly declared: ReadonlyArray<CheckDefinition>
    readonly asked: Ref.Ref<ReadonlyArray<Asked>>
    readonly verdict: string
    readonly reason: string
  } & IntegrationQueueOptions,
) =>
  Effect.gen(function* () {
    const { filename, declared, asked, verdict, reason, ...options } = input
    const command = yield* binary('jj')
    const git = yield* binary('git')
    // Built for the whole test, not around this effect: a layer provided to the kernel closes its connection when it returns.
    const services = yield* Layer.build(SqlitePlatform.node({ filename }))
    return yield* makeKernel([
      runsPlugin(),
      threadsPlugin,
      workspaceJjPlugin({ command, git: { command: git }, environment }),
      toolsCorePlugin(),
      projectChecksPlugin({ checks: [...declared] }),
      rulesJudge({ asked, verdict, reason }),
      integrationQueuePlugin(options),
    ]).pipe(Effect.provideContext(services))
  })

/** A path outside every repository the suite creates: the flaky check marks it, so it fails exactly once. */
const marker = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  return path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-flake-advice-' }), 'marker')
})

/** A declared check that fails its first run and passes every later one: the gate reruns it alone and it goes green. */
const failsOnce = (path: string): CheckDefinition => ({
  id: 'flaky',
  command: '/bin/sh',
  args: ['-c', 'test -f "$1" && exit 0; touch "$1"; exit 1', 'flaky', path],
})

/** One thread enqueued, watched until its entry settled: the entry, the questions the judge read and its kernel. */
const landOneFlakyThread = (input: { readonly verdict: string; readonly reason: string } & IntegrationQueueOptions) =>
  Effect.gen(function* () {
    const asked = yield* Ref.make<ReadonlyArray<Asked>>([])
    const { root } = yield* initRepo
    const kernel: KernelShape = yield* boot({ filename: yield* database, declared: [failsOnce(yield* marker)], asked, ...input })
    const thread = yield* preparedThread(kernel, { root, title: 'flaky', file: 'f.txt', content: 'f\n', message: 'adds f.txt' })
    const watched = yield* collect(kernel, 1)
    yield* kernel.invoke(integrationsEnqueue, { thread: thread.id }).pipe(withInvocation(asThread(thread.id)))
    const outcome = yield* Fiber.join(watched)
    return { asked: yield* Ref.get(asked), entry: [...outcome.latest.values()][0] }
  })

describe('integration queue flake advice', () => {
  it.live(
    'off (the default) lands the flake as before and asks no judge',
    () =>
      Effect.gen(function* () {
        const { asked, entry } = yield* landOneFlakyThread({ verdict: 'pass', reason: 'this would be recorded if anyone asked' })
        assert.strictEqual(entry?.status, 'landed', entry?.note ?? undefined)
        assert.include(entry?.note ?? '', 'landed with a flake: flaky', 'the flake note is the one the rule wrote')
        assert.notInclude(entry?.note ?? '', 'judge', 'off records no advice')
        assert.lengthOf(asked, 0, 'off spends no tokens: decide.ask is never called')
      }).pipe(Effect.provide(platform)),
    // One real jj repository, a rebase, a gate run and a landing: the budget of the spawned commands, not a sleep.
    60_000,
  )

  it.live(
    'a judge that reads the flake records its answer on the landed entry, and the verdict stands',
    () =>
      Effect.gen(function* () {
        const { asked, entry } = yield* landOneFlakyThread({
          flakeAdvice: 'decide',
          verdict: 'pass',
          reason: 'the marker file it touches lives outside the repo',
        })
        assert.strictEqual(entry?.status, 'landed', 'the gate passed on the rerun: advice never reopens the verdict')
        assert.deepStrictEqual([...(entry?.failedChecks ?? [])], ['flaky'], 'the entry still names the check that flaked')
        assert.include(entry?.note ?? '', 'landed with a flake: flaky', 'the flake line stays first')
        assert.include(entry?.note ?? '', 'A judge read the receipt and called it a flake: the marker file it touches lives outside the repo')
        assert.lengthOf(asked, 1, 'asked once, for the one entry whose gate flaked')
        assert.include(asked[0]?.question ?? '', 'flaky, or a real failure', 'the question is the flake one')
        assert.include(asked[0]?.evidence ?? '', 'flaky', 'the judge reads the check that failed')
        assert.include(asked[0]?.evidence ?? '', '1 entry', 'and the size of the gate it failed in')
      }).pipe(Effect.provide(platform)),
    60_000,
  )

  it.live(
    'a judge that reads a real failure records that too, and the entry still lands on the rule’s verdict',
    () =>
      Effect.gen(function* () {
        const { asked, entry } = yield* landOneFlakyThread({ flakeAdvice: 'decide', verdict: 'fail', reason: 'the rerun passed for the wrong reason' })
        assert.strictEqual(entry?.status, 'landed', 'the gate’s verdict stands: a judge cannot re-gate a landing')
        assert.include(entry?.note ?? '', 'landed with a flake: flaky')
        assert.include(entry?.note ?? '', 'A judge read the receipt and called it a real failure: the rerun passed for the wrong reason')
        assert.lengthOf(asked, 1)
      }).pipe(Effect.provide(platform)),
    60_000,
  )

  it.live(
    'an abstaining judge records nothing and the flake note stands alone',
    () =>
      Effect.gen(function* () {
        const { asked, entry } = yield* landOneFlakyThread({ flakeAdvice: 'decide', verdict: 'not sure', reason: 'ask me again later' })
        assert.strictEqual(entry?.status, 'landed', 'an unreadable answer keeps the rule’s verdict')
        assert.include(entry?.note ?? '', 'landed with a flake: flaky')
        assert.notInclude(entry?.note ?? '', 'judge', 'an answer no verdict can be read from adds nothing')
        assert.lengthOf(asked, 1, 'the judge was asked and abstained')
      }).pipe(Effect.provide(platform)),
    60_000,
  )
})
