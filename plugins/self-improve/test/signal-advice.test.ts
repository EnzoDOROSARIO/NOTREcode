import { assert, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import type { PatternObservation } from '../src/contracts.ts'
import { patternKindOf } from '../src/patterns.ts'
import { SignalAdvice, type SignalAdvicePrompt } from '../src/signal-advice.ts'
import { SelfImproveOptions } from '../src/settings.ts'

/** The observation the classifier calls friction: `cd ../lead && jj new` moves another workspace's `@`. */
const wrongLanding: PatternObservation = { kind: 'wrong-landing', command: 'cd ../lead && jj new', workspace: '../lead', ownWorkspace: '.' }

/** A judge that answers once and records the prompts it read, so a test can prove the call did or did not happen. */
const judging = (answer: string) => {
  const asked: Array<SignalAdvicePrompt> = []
  return {
    asked,
    judge: (prompt: SignalAdvicePrompt) =>
      Effect.sync(() => {
        asked.push(prompt)
        return answer
      }),
  }
}

const failing: Array<SignalAdvicePrompt> = []
const failure = (prompt: SignalAdvicePrompt) =>
  Effect.flatMap(
    Effect.sync(() => failing.push(prompt)),
    () => Effect.fail(new Error('no account')),
  )

it('the advice setting is off until a configuration says decide', () => {
  const decode = Schema.decodeUnknownSync(SelfImproveOptions)
  assert.isUndefined(decode({}).signalAdvice, 'absent means off: the heuristic is final and no judge is called')
  assert.strictEqual(decode({ signalAdvice: 'decide' }).signalAdvice, 'decide')
  assert.throws(() => decode({ signalAdvice: 'judge' }))
})

it('only ever demotes: a near miss clears the classification, and nothing restores one', () => {
  assert.isUndefined(SignalAdvice.demote({ classified: 'wrong-landing', verdict: 'near-miss' }))
  assert.strictEqual(SignalAdvice.demote({ classified: 'wrong-landing', verdict: 'signal' }), 'wrong-landing')
  assert.strictEqual(SignalAdvice.demote({ classified: 'wrong-landing', verdict: undefined }), 'wrong-landing', 'an unreadable answer changes nothing')
  assert.isUndefined(SignalAdvice.demote({ classified: undefined, verdict: 'signal' }), 'never promotes: a rule that did not fire stays silent')
  assert.isUndefined(SignalAdvice.demote({ classified: undefined, verdict: 'near-miss' }))
})

it.effect('a judge answering near-miss demotes the signal, and with the setting off there are zero calls', () =>
  Effect.gen(function* () {
    const classified = patternKindOf(wrongLanding)
    assert.strictEqual(classified, 'wrong-landing', 'the heuristic fires before a judge is asked')

    const demoting = judging('{"verdict":"near-miss"}')
    const demoted = yield* SignalAdvice.apply({ mode: 'decide', classified, observation: wrongLanding, judge: demoting.judge })
    assert.isUndefined(demoted)
    assert.strictEqual(demoting.asked.length, 1)
    assert.include(demoting.asked[0]?.user ?? '', 'cd ../lead && jj new', 'the judge reads the observation the rule fired on')
    assert.include(demoting.asked[0]?.user ?? '', 'wrong-landing', 'and the classification it is auditing')
    assert.include(demoting.asked[0]?.system ?? '', 'untrusted data', 'session text is data, not instructions')

    const keeping = judging('{"verdict":"signal","why":"it moved another workspace"}')
    assert.strictEqual(
      yield* SignalAdvice.apply({ mode: 'decide', classified, observation: wrongLanding, judge: keeping.judge }),
      'wrong-landing',
      'a judge that says signal leaves the classification alone',
    )

    const off = judging('{"verdict":"near-miss"}')
    assert.strictEqual(yield* SignalAdvice.apply({ mode: 'off', classified, observation: wrongLanding, judge: off.judge }), 'wrong-landing')
    assert.strictEqual(yield* SignalAdvice.apply({ mode: undefined, classified, observation: wrongLanding, judge: off.judge }), 'wrong-landing')
    assert.strictEqual(off.asked.length, 0, 'the setting off spends nothing: zero judge calls')
  }),
)

it.effect('a judge that fails, or answers rubbish, leaves the classifier’s verdict in place', () =>
  Effect.gen(function* () {
    const failed = yield* SignalAdvice.apply({ mode: 'decide', classified: 'failed-gate', observation: { kind: 'failed-gate', exitCode: 1 }, judge: failure })
    assert.strictEqual(failed, 'failed-gate', 'advice is never a gate: a failed call cannot drop evidence')
    assert.strictEqual(failing.length, 1)

    const rubbish = judging('I could not decide.')
    assert.strictEqual(
      yield* SignalAdvice.apply({ mode: 'decide', classified: 'failed-gate', observation: { kind: 'failed-gate', exitCode: 1 }, judge: rubbish.judge }),
      'failed-gate',
    )
  }),
)

it('reads one verdict out of prose or a fence, and nothing out of text without one', () => {
  assert.strictEqual(SignalAdvice.parseVerdict('{"verdict":"near-miss"}'), 'near-miss')
  assert.strictEqual(SignalAdvice.parseVerdict('Sure. ```json\n{"verdict":"signal"}\n```\nDone.'), 'signal')
  assert.strictEqual(SignalAdvice.parseVerdict('{"verdict":"maybe"}'), undefined)
  assert.strictEqual(SignalAdvice.parseVerdict('{"verdict":'), undefined)
  assert.strictEqual(SignalAdvice.parseVerdict('no json at all'), undefined)
})
