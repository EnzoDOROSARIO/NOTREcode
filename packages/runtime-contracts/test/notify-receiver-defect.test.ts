import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Cause, Effect, Logger, Schema } from 'effect'
import { NotificationKinds, notifyPublish, type PublishReceipt } from '../src/notifications.ts'

/**
 * A receiver that dies is a bug in the receiver, not a routing failure: the producer still answers `Failed` (it must
 * never answer `Accepted`), but the cause belongs in the trace and the message handed back is the whole one. A receipt
 * cut at the first line, with no log to look at, cannot be diagnosed without a rerun.
 */

const Payload = Schema.Struct({ runId: Schema.String })

const runFinishedKind = NotificationKinds.define({
  id: 'runs.finished',
  title: 'A test notification',
  version: 1,
  producer: 'runs',
  payload: Payload,
  severity: 'info',
})

const input = {
  kind: runFinishedKind,
  payload: { runId: 'r1' },
  audience: { _tag: 'Caller' as const },
  eventId: 'run:r1:finished',
  subject: { kind: 'run', id: 'r1', thread: 't1' },
  title: 'The run finished',
  occurredAt: 1_000,
  dedupeKey: 'run:r1',
}

/** Three lines, so a receipt that keeps only the first is provably truncated. */
const died = ['the receiver died', 'while writing the run row', 'and left its transaction open']
const diedMessage = died.join('\n')

/** A receiver whose impl dies on a multi-line message: the shape a `Failed` receipt has to carry whole. */
const dyingReceiver = definePlugin({
  id: 'dying-receiver',
  version: '1',
  operations: [notifyPublish],
  setup: Effect.succeed([
    contribute(notifyPublish).impl({
      name: 'die',
      run: () => Effect.die(new Error(diedMessage)),
    }),
  ]),
})

/** One log entry as the test reads it: its level, its message, and the cause the logging fiber carried. */
interface Logged {
  readonly level: string
  readonly message: ReadonlyArray<unknown>
  readonly cause: string
}

/**
 * The logs a run emits alongside its receipt. The logger is installed as the only one in the publishing fiber, which is
 * where the cause of a receiver defect has to be logged: nothing else about the run says the receiver died.
 */
const withLogs = <E, R>(
  effect: Effect.Effect<PublishReceipt, E, R>,
): Effect.Effect<{ readonly receipt: PublishReceipt; readonly logged: ReadonlyArray<Logged> }, E, R> => {
  const logged: Array<Logged> = []
  const logger = Logger.make<unknown, void>(options => {
    logged.push({
      level: options.logLevel,
      message: Array.isArray(options.message) ? options.message : [options.message],
      cause: Cause.pretty(options.cause),
    })
  })
  return Effect.map(effect.pipe(Effect.provideService(Logger.CurrentLoggers, new Set([logger]))), receipt => ({ receipt, logged }))
}

describe('a notify receiver that dies', () => {
  it.live('logs its cause and answers Failed with the whole message', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* makeKernel([dyingReceiver])
        const { receipt, logged } = yield* withLogs(NotificationKinds.publish(input).pipe(Effect.provideService(Kernel, kernel)))
        assert.strictEqual(receipt._tag, 'Failed', 'a receiver that died never accepted the notification')
        const warnings = logged.filter(entry => entry.level === 'Warn')
        assert.isAbove(warnings.length, 0, 'the defect is logged, so a trace says who died and why')
        const cause = warnings.map(entry => entry.cause).join('\n')
        for (const line of died) assert.include(cause, line, 'the logged cause keeps every line of the message')
        if (receipt._tag !== 'Failed') return
        for (const line of died) assert.include(receipt.message, line, 'the receipt keeps the whole message, not only its first line')
      }),
    ),
  )
})
