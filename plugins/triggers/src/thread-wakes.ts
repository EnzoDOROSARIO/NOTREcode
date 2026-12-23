import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { runsList } from '@notrecode/runs/contracts'
import { type ThreadFacts, type ThreadWake, threadsCountsChanges, threadsFacts, threadsPlacementFacts } from '@notrecode/threads/facts'
import { Clock, Effect, Stream } from 'effect'
import { type Trigger, wakeThreadOf } from './contracts.ts'
import type { StoredTrigger } from './store.ts'
import { Template } from './template.ts'
import { TimeSchedule } from './time-schedule.ts'

const goingOn = ['queued', 'running', 'waitingApproval', 'waiting', 'paused'] as const

/** The runs a `run` trigger names, `[]` for any other source. */
const targetsOf = (trigger: Trigger): ReadonlyArray<string> => {
  if (trigger.source.type !== 'run') return []
  const runIds = Template.fieldOf(trigger.source.config, 'runIds')
  return Array.isArray(runIds) ? runIds.filter(id => typeof id === 'string') : []
}

/** What the wake waits for, in a row's words: run ids say nothing to a person, so named runs are counted. */
const wordsOf = (trigger: Trigger): string => {
  const targets = targetsOf(trigger).length
  if (targets > 0) return targets === 1 ? 'a run to finish' : `${targets} runs to finish`
  return trigger.summary
}

/** Any message starts an idle thread anyway, so a wake on a thread's own messages is nothing that thread waits for. */
const onOwnMessages = (trigger: Trigger, thread: string) => trigger.source.type === 'thread' && Template.fieldOf(trigger.source.config, 'threadId') === thread

/**
 * The wake each thread is parked on, by thread: an enabled trigger that will wake it once (a reminder, a landing, a merged
 * pull request, "all these runs"), or one naming runs that still go. A repeating timer, a cron, or a standing watch on a
 * thread, a process or an event never makes a thread wait: it would read as waiting for ever. The soonest clock wins, then the newest.
 */
const armedWakes = (input: { readonly stored: ReadonlyArray<StoredTrigger>; readonly going: ReadonlySet<string>; readonly now: number }) => {
  const wakes = new Map<string, ThreadWake>()
  for (const { trigger, cursor } of input.stored) {
    const thread = wakeThreadOf(trigger.action)
    if (thread === null || !trigger.enabled || onOwnMessages(trigger, thread)) continue
    const targets = targetsOf(trigger)
    if (targets.length > 0 ? !targets.some(id => input.going.has(id)) : !trigger.once) continue
    const at = TimeSchedule.nextFireAt({ ...trigger, cursor, now: input.now })
    const known = wakes.get(thread)
    if (known === undefined || (at !== null && (known.at === null || at < known.at))) wakes.set(thread, { on: wordsOf(trigger), at })
  }
  return wakes
}

type WakeFacts = Pick<ThreadFacts, 'thread' | 'parent' | 'state' | 'wake'>

/** Only a subagent's thread waits on its wake: a person's own thread with a reminder set stays where it was. */
const mayWait = (facts: WakeFacts) => facts.parent !== null && facts.state === 'idle'

/**
 * A subagent whose turn ended but which an armed wake will start again is waiting, not finished: its facts say so and name
 * the wake, for the row (`threads.facts`) and for the counts and subagent rows (`threads.placementFacts`) alike. Both run
 * after the agent loop filled the state its runs give.
 */
const contributions = (input: { readonly wakes: Effect.Effect<ReadonlyArray<StoredTrigger>, unknown>; readonly changes: Stream.Stream<unknown> }) => {
  const waiting = <F extends WakeFacts>(facts: ReadonlyArray<F>) =>
    Effect.gen(function* () {
      if (!facts.some(mayWait)) return facts
      const threads = new Set(facts.flatMap(each => (mayWait(each) ? [each.thread] : [])))
      const stored = (yield* input.wakes).filter(({ trigger }) => threads.has(wakeThreadOf(trigger.action) ?? ''))
      if (stored.length === 0) return facts
      const kernel = yield* Kernel
      const targets = [...new Set(stored.flatMap(({ trigger }) => targetsOf(trigger)))].slice(0, 1000)
      const going = targets.length === 0 ? [] : yield* kernel.invoke(runsList, { runIds: targets, states: goingOn, limit: 1000 })
      const wakes = armedWakes({ stored, going: new Set(going.map(run => run.runId)), now: yield* Clock.currentTimeMillis })

      return facts.map(each => {
        const wake = mayWait(each) ? wakes.get(each.thread) : undefined
        return wake === undefined ? each : { ...each, state: 'waiting' as const, wake }
      })
    }).pipe(Effect.orElseSucceed(() => facts))

  return [
    whenLoaded(
      contribute(threadsFacts).finalize({
        name: 'armed-wakes',
        band: 'resilience',
        map: output =>
          Effect.map(waiting(output.facts), facts => ({
            facts: facts.map(each => (each.wake === null ? each : { ...each, activity: `Waits for ${each.wake.on}` })),
          })),
      }),
    ),
    whenLoaded(
      contribute(threadsPlacementFacts).finalize({
        name: 'armed-wakes',
        band: 'resilience',
        map: output => Effect.map(waiting(output.facts), facts => ({ facts })),
      }),
    ),
    // Arming, cancelling or firing a wake moves a thread in or out of Active.
    whenLoaded(
      contribute(threadsCountsChanges).around({
        name: 'armed-wakes',
        wrap: next => value => Stream.merge(next(value), Stream.as(input.changes, {})),
      }),
    ),
  ]
}

export class ThreadWakes {
  static readonly armed = armedWakes
  static readonly contributions = contributions
}
