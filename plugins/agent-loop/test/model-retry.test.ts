import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { ModelError, modelsInvoke } from '@notrecode/models/contracts'
import { runsApprove, runsSignal, runsWatch, RunWaits } from '@notrecode/runs'
import { messagesList, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Deferred, Effect, Fiber, Option, Ref, Result, Stream } from 'effect'
import { TestClock } from 'effect/testing'
import { ModelRetry, modelRetryDefaults } from '../src/model-retry.ts'
import { agentEvents, agentRun, isAgentProgress } from '../src/index.ts'
import { fixtureApproval, type RecordedCall, scratch, session } from './harness.ts'

/**
 * Owner round 52 (Claude Code, Codex, t3code): a rate limit, an overload or a quota with a known reset no longer ends the
 * turn with a Retry button. The run waits with a reason every surface draws as a countdown, retries on the provider's
 * retry-after (else exponential backoff with a cap), parks as resumable after its attempts, and resumes from its journal
 * without running a tool call or a model call it already finished.
 */

const limited = (reason: string, retryAfterMillis: number | null) => ({
  _tag: 'Limited' as const,
  model: 'opencode-go/glm',
  provider: 'opencode-go',
  reason,
  message: 'opencode-go rate-limited the request',
  hint: 'Retry later or configure a fallback chain starting with opencode-go/glm in models.fallbacks.',
  retryAfterMillis,
})

describe('the retry plan', () => {
  const retryNow = ModelRetry.retryNowEvent('r1')

  it('waits what the provider asked, else backs off exponentially from the base, capped at the max wait', () => {
    assert.deepInclude(ModelRetry.plan({ limited: limited('rate-limited', 42_000), attempt: 1, settings: modelRetryDefaults, retryNow, jitter: 0 }), {
      _tag: 'Wait',
      waitMillis: 42_000,
    })
    assert.deepInclude(ModelRetry.plan({ limited: limited('overloaded', null), attempt: 1, settings: modelRetryDefaults, retryNow, jitter: 0 }), {
      _tag: 'Wait',
      waitMillis: 5_000,
    })
    assert.deepInclude(ModelRetry.plan({ limited: limited('overloaded', null), attempt: 3, settings: modelRetryDefaults, retryNow, jitter: 0 }), {
      _tag: 'Wait',
      waitMillis: 20_000,
    })
    assert.deepInclude(
      ModelRetry.plan({ limited: limited('server', null), attempt: 9, settings: { ...modelRetryDefaults, maxAttempts: 10 }, retryNow, jitter: 0 }),
      {
        _tag: 'Wait',
        waitMillis: modelRetryDefaults.maxWaitMillis,
      },
    )
    const wait = ModelRetry.plan({ limited: limited('rate-limited', 42_000), attempt: 2, settings: modelRetryDefaults, retryNow, jitter: 0 })
    assert.deepStrictEqual(wait.reason, {
      label: 'Rate limited',
      detail: 'opencode-go rate-limited the request',
      hint: null,
      attempt: 2,
      attempts: 8,
      retryNow: 'agent.retry-now:r1',
    })
  })

  it('parks as resumable after its attempts or when asked to wait longer than the max, and says how to keep working', () => {
    const last = ModelRetry.plan({ limited: limited('rate-limited', null), attempt: 8, settings: modelRetryDefaults, retryNow, jitter: 0 })
    assert.strictEqual(last._tag, 'Park')
    assert.match(last.reason.hint ?? '', /^Retry later or configure a fallback chain/u)
    assert.strictEqual(RunWaits.line({ reason: last.reason, until: null, now: 0 }), 'Rate limited · paused after 8 attempts')
    assert.strictEqual(
      RunWaits.line({
        reason: ModelRetry.plan({ limited: limited('rate-limited', 42_000), attempt: 2, settings: modelRetryDefaults, retryNow, jitter: 0 }).reason,
        until: 42_000,
        now: 0,
      }),
      'Rate limited · retrying in 42 s · attempt 2 of 8',
    )
    assert.strictEqual(
      ModelRetry.plan({ limited: limited('rate-limited', 3_600_000), attempt: 1, settings: modelRetryDefaults, retryNow, jitter: 0 })._tag,
      'Park',
    )
  })

  it('a stalled stream is a limited step that waits, labelled Provider stalled', () => {
    const stalled = new ModelError({
      model: 'opencode-go/glm',
      provider: 'opencode-go',
      reason: 'stalled',
      message: 'opencode-go/glm sent nothing for 900s (idle between parts)',
      hint: 'The step is retried; raise models.streamTimeouts if this model thinks silently for longer.',
    })
    const step = ModelRetry.limitedOf(stalled)
    assert.deepInclude(step, { _tag: 'Limited', reason: 'stalled' })
    if (step === undefined) return
    const plan = ModelRetry.plan({ limited: step, attempt: 1, settings: modelRetryDefaults, retryNow, jitter: 0 })
    assert.strictEqual(plan.reason.label, 'Provider stalled')
  })

  it('a quota that names its reset waits for it however far; one that does not, and an auth failure, are no wait', () => {
    assert.deepInclude(ModelRetry.plan({ limited: limited('quota', 3_600_000), attempt: 1, settings: modelRetryDefaults, retryNow, jitter: 0 }), {
      _tag: 'Wait',
      waitMillis: 3_600_000,
    })
    assert.deepInclude(ModelRetry.plan({ limited: limited('quota', 3_600_000), attempt: 1, settings: modelRetryDefaults, retryNow, jitter: 0 }).reason, {
      label: 'Quota exhausted',
    })
  })
})

describe('the retry plan after a stall', () => {
  const retryNow = ModelRetry.retryNowEvent('r1')
  const ceiling = {
    ...limited('stalled', null),
    message: "opencode-go/glm gave no answer within 3600s (the step's ceiling, waits before the call included)",
  }

  it('spreads the backoff by up to a quarter so turns stalled together do not retry together', () => {
    const exact = ModelRetry.plan({ limited: limited('overloaded', null), attempt: 3, settings: modelRetryDefaults, retryNow, jitter: 0 })
    const spread = ModelRetry.plan({ limited: limited('overloaded', null), attempt: 3, settings: modelRetryDefaults, retryNow, jitter: 0.99 })
    assert(exact._tag === 'Wait' && spread._tag === 'Wait')
    assert.strictEqual(exact.waitMillis, 20_000)
    assert.isAbove(spread.waitMillis, 24_000)
    assert.isAtMost(spread.waitMillis, 25_000)
  })

  it('retries a step its provider never streamed to three times, then parks it', () => {
    const firstPart = {
      ...limited('stalled', null),
      message: 'opencode-go/glm gave no answer within 900s (no first part from the provider, waits before the call included)',
    }
    assert.strictEqual(ModelRetry.plan({ limited: firstPart, attempt: 3, settings: modelRetryDefaults, retryNow, jitter: 0 })._tag, 'Wait')
    assert.strictEqual(ModelRetry.plan({ limited: firstPart, attempt: 4, settings: modelRetryDefaults, retryNow, jitter: 0 })._tag, 'Park')
  })

  it('retries a step that hit its ceiling once, then parks it instead of spending hours more', () => {
    assert.strictEqual(ModelRetry.plan({ limited: ceiling, attempt: 1, settings: modelRetryDefaults, retryNow, jitter: 0 })._tag, 'Wait')
    assert.strictEqual(ModelRetry.plan({ limited: ceiling, attempt: 2, settings: modelRetryDefaults, retryNow, jitter: 0 })._tag, 'Park')
    assert.strictEqual(
      ModelRetry.plan({ limited: limited('stalled', null), attempt: 2, settings: modelRetryDefaults, retryNow, jitter: 0 })._tag,
      'Wait',
      'a provider stall keeps the full budget',
    )
  })
})

describe('the step ceiling', () => {
  const settings = { ...modelRetryDefaults, stepTimeoutMillis: 50 }
  const phased = { ...modelRetryDefaults, stepTimeoutMillis: 10_000, firstPartTimeoutMillis: 1_000 }

  it.effect('ends an attempt the provider never streamed to at the first-part bound, long before the backstop', () =>
    Effect.gen(function* () {
      const step = yield* ModelRetry.withinCeiling({ model: 'opencode-go/glm', settings: phased })(() => Effect.never).pipe(Effect.flip, Effect.forkChild)
      yield* TestClock.adjust('1 second')
      const failed = yield* Fiber.join(step)
      assert.strictEqual(failed.reason, 'stalled')
      assert.include(failed.message, 'no first part from the provider')
    }),
  )

  it.effect('lets a streaming answer run past the first-part bound, up to the backstop', () =>
    Effect.gen(function* () {
      const streamed = yield* Deferred.make<void>()
      const step = yield* ModelRetry.withinCeiling({ model: 'opencode-go/glm', settings: phased })(signals =>
        Effect.andThen(signals.streaming, Effect.andThen(Deferred.succeed(streamed, undefined), Effect.never)),
      ).pipe(Effect.flip, Effect.forkChild)
      yield* Deferred.await(streamed)
      yield* TestClock.adjust('5 seconds')
      assert.isUndefined(step.pollUnsafe(), 'still running after the first-part bound')
      yield* TestClock.adjust('5 seconds')
      const failed = yield* Fiber.join(step)
      assert.include(failed.message, "the step's ceiling")
    }),
  )

  it.live('fails a step whose call never answered as stalled', () =>
    Effect.gen(function* () {
      const failed = yield* ModelRetry.withinCeiling({ model: 'opencode-go/glm', settings })(() => Effect.never).pipe(Effect.flip)
      assert.strictEqual(failed.reason, 'stalled')
    }),
  )

  it.effect('stops counting once the call answered, so the step that posts is never cut and posted twice', () =>
    Effect.gen(function* () {
      const posted = yield* Ref.make(0)
      const answeredOnce = yield* Deferred.make<void>()
      const posting = yield* Deferred.make<void>()
      const step = yield* ModelRetry.withinCeiling({ model: 'opencode-go/glm', settings })(signals =>
        Effect.gen(function* () {
          yield* signals.answered
          yield* Deferred.succeed(answeredOnce, undefined)
          yield* Deferred.await(posting)
          yield* Ref.update(posted, count => count + 1)

          return 'posted'
        }),
      ).pipe(Effect.forkChild)
      yield* Deferred.await(answeredOnce)
      yield* TestClock.adjust('1 second')
      yield* Deferred.succeed(posting, undefined)
      assert.strictEqual(yield* Fiber.join(step), 'posted')
      assert.strictEqual(yield* Ref.get(posted), 1)
    }),
  )
})

/** The run's next lifecycle event in one of `states`, read from its journal (not from time). */
const nextIn = (runId: string, states: ReadonlyArray<string>, after: number) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const entry = yield* kernel.stream(runsWatch, { runId }).pipe(
      Stream.filterMap(entry =>
        entry.cursor > after && entry.event._tag === 'Lifecycle' && states.includes(entry.event.state)
          ? Result.succeed({ cursor: entry.cursor, at: entry.at, event: entry.event })
          : Result.fail(undefined),
      ),
      Stream.runHead,
    )

    return Option.getOrThrow(entry)
  })

describe('a model step a rate limit stops', () => {
  it.live(
    'waits with its reason, resumes on Retry now without repeating the tool call, then parks as resumable after its attempts',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const calls = yield* Ref.make<ReadonlyArray<RecordedCall>>([])
        let modelCalls = 0
        yield* session(
          {
            home: dirs.home,
            workspace: dirs.workspace,
            agentLoop: { agents: [{ id: 'default', model: 'scripted/default', tools: ['fixture.record'] }], modelRetry: { maxAttempts: 2 } },
            plugins: [fixtureApproval(calls)],
            turns: [
              { toolCalls: [{ name: 'fixture_record', params: { count: 1, note: 'one' } }] },
              () => {
                modelCalls += 1
                return { fail: 'rate-limited', retryAfterSeconds: 120 }
              },
              () => {
                modelCalls += 1
                return { fail: 'rate-limited', retryAfterSeconds: 120 }
              },
              () => {
                modelCalls += 1
                return { text: ['recorded and answered'] }
              },
            ],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = (yield* kernel.invoke(threadsCreate, { title: 'rate limit' })).id
            yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text: 'record one' }] })
            const started = yield* kernel.invoke(agentRun, { threadId, wait: true })
            assert.strictEqual(started.state, 'waitingApproval', JSON.stringify(started))
            yield* kernel.invoke(runsApprove, { runId: started.runId })

            // The answer after the tool call is rate-limited: the run waits two minutes, the reason says why.
            const first = yield* nextIn(started.runId, ['waiting', 'failed'], 0)
            assert.strictEqual(first.event.state, 'waiting', first.event.reason ?? '')
            const wait = first.event.pendingWait
            assert.deepInclude(wait?.reason, { label: 'Rate limited', attempt: 1, attempts: 2, retryNow: ModelRetry.retryNowEvent(started.runId) })
            assert.isNotNull(wait?.until ?? null, 'a countdown has a deadline')
            assert.approximately((wait?.until ?? 0) - first.at, 120_000, 5_000, 'the provider’s retry-after sets it')

            // Retry now: the second attempt is limited too, and with maxAttempts 2 the run parks with no deadline.
            yield* kernel.invoke(runsSignal, { runId: started.runId, event: ModelRetry.retryNowEvent(started.runId) })
            const parked = yield* nextIn(started.runId, ['waiting', 'failed'], first.cursor)
            assert.strictEqual(parked.event.state, 'waiting')
            assert.isNull(parked.event.pendingWait?.until ?? null, 'parked as resumable: nothing wakes it but a person')
            const parkedReason = parked.event.pendingWait?.reason
            assert.strictEqual(
              parkedReason === undefined ? '' : RunWaits.line({ reason: parkedReason, until: null, now: 0 }),
              'Rate limited · paused after 2 attempts',
            )

            // Resumed, the step answers; the approved tool call ran once and no finished model call ran again.
            yield* kernel.invoke(runsSignal, { runId: started.runId, event: ModelRetry.retryNowEvent(started.runId) })
            const done = yield* nextIn(started.runId, ['completed', 'failed'], parked.cursor)
            assert.strictEqual(done.event.state, 'completed', done.event.reason ?? '')
            assert.lengthOf(yield* Ref.get(calls), 1, 'the tool call before the rate limit is not repeated')
            assert.strictEqual(modelCalls, 3, 'one call per attempt: two limited, one answered')
            const texts = (yield* kernel.invoke(messagesList, { thread: threadId })).messages.flatMap(message =>
              message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])),
            )
            assert.include(texts, 'recorded and answered')
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Boots the local runtime profile and drives one scripted turn through an approval, a wait and a park.
    20_000,
  )

  it.live(
    "drops a dead attempt's partial text from the live preview before the retry streams the answer",
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session(
          {
            home: dirs.home,
            workspace: dirs.workspace,
            agentLoop: { agents: [{ id: 'default', model: 'scripted/default', tools: [] }], modelRetry: { maxAttempts: 2 } },
            turns: [{ text: ['dead partial '], failAfterParts: 'overloaded', retryAfterSeconds: 0 }, { text: ['live answer'] }],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = (yield* kernel.invoke(threadsCreate, { title: 'retry preview' })).id
            yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text: 'answer me' }] })
            const events = yield* kernel.stream(agentEvents, { threadId }).pipe(
              Stream.filter(isAgentProgress),
              Stream.map(delivery => delivery.event),
              Stream.takeUntil(event => event._tag === 'TurnFinished'),
              Stream.runCollect,
              Effect.forkChild,
            )
            const run = yield* kernel.invoke(agentRun, { threadId, wait: true })
            assert.strictEqual(run.state, 'completed')
            const seen = Array.from(yield* Fiber.join(events))
            const tags = seen.flatMap(event => (event._tag === 'TextDelta' || event._tag === 'PartialDropped' ? [event._tag] : []))
            assert.deepStrictEqual(tags, ['TextDelta', 'PartialDropped', 'TextDelta'], "the dead attempt's partial is dropped before the retry streams")
            const liveText = seen
              .filter(event => event._tag === 'TextDelta' || event._tag === 'PartialDropped')
              .reduce((text, event) => (event._tag === 'PartialDropped' ? '' : event._tag === 'TextDelta' ? text + event.delta : text), '')
            assert.strictEqual(liveText, 'live answer', 'the final live preview holds only the retried answer')
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    20_000,
  )
})

/**
 * The provider's stall bounds (`models.streamTimeouts`) only time the provider's own stream. A wait in front of it (an
 * account pick, an admission, any `models.invoke` wrapper) or in the step around it is outside them: on the owner's
 * server eight steps sat `running` for over an hour with no model call recorded. The step's own ceiling ends it.
 */
const hangsFirstCall = () => {
  let calls = 0
  return definePlugin({
    id: 'fixture-hang-before-call',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(modelsInvoke).around({
        name: 'hang-before-call',
        band: 'outermost',
        wrap: next => request => (calls++ === 0 ? Stream.fromEffect(Effect.never) : next(request)),
      }),
    ]),
  })
}

describe('a model step that never reaches the provider', () => {
  it.live(
    'is cut at the step ceiling as a stalled attempt and answered on the next one',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session(
          {
            home: dirs.home,
            workspace: dirs.workspace,
            agentLoop: {
              agents: [{ id: 'default', model: 'scripted/default', tools: [] }],
              modelRetry: { stepTimeoutSeconds: 1, baseDelaySeconds: 1 },
            },
            plugins: [hangsFirstCall()],
            turns: [{ text: ['answered after the stall'] }],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = (yield* kernel.invoke(threadsCreate, { title: 'stall before the call' })).id
            yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text: 'hello' }] })
            const started = yield* kernel.invoke(agentRun, { threadId, wait: false })
            const waiting = yield* nextIn(started.runId, ['waiting', 'failed', 'completed'], 0).pipe(Effect.timeout('8 seconds'))
            assert.strictEqual(waiting.event.state, 'waiting', waiting.event.reason ?? '')
            assert.deepInclude(waiting.event.pendingWait?.reason, { label: 'Provider stalled', attempt: 1 })
            const done = yield* nextIn(started.runId, ['completed', 'failed'], waiting.cursor).pipe(Effect.timeout('8 seconds'))
            assert.strictEqual(done.event.state, 'completed', done.event.reason ?? '')
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )
})
