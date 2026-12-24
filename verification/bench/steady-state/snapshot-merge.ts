import * as NodeServices from '@effect/platform-node/NodeServices'
import type { Message } from '../../../plugins/threads/src/contracts.ts'
import { Console, Effect, Stdio } from 'effect'
import { step } from '../../../apps/tui/src/app/loop.ts'
import { TuiModel } from '../../../apps/tui/src/app/model.ts'
import { openThread, ThreadViewPart } from '../../../plugins/threads/src/ui/thread-view-part.ts'

/**
 * How long the web thread view and the TUI take to apply one `messages.watch` snapshot of N messages, the update a
 * long thread's open runs on the UI thread (Chromium's main thread, the terminal's event loop).
 *
 *   node verification/bench/steady-state/snapshot-merge.ts [messages=10000] [rounds=5]
 *
 * Prints one JSON line with the median and max milliseconds per surface. A bench, not a test: it never asserts on time.
 */

const timed = (rounds: number, apply: () => void) => {
  const samples: Array<number> = []
  for (let round = 0; round < rounds; round++) {
    const started = performance.now()
    apply()
    samples.push(performance.now() - started)
  }
  const sorted = samples.toSorted((left, right) => left - right)
  return { medianMs: Math.round((sorted[Math.floor(sorted.length / 2)] ?? 0) * 10) / 10, maxMs: Math.round((sorted.at(-1) ?? 0) * 10) / 10 }
}

const program = Effect.gen(function* () {
  const args = yield* (yield* Stdio.Stdio).args
  const count = Number(args[0] ?? '10000')
  const rounds = Number(args[1] ?? '5')
  const messages: ReadonlyArray<Message> = Array.from({ length: count }, (_, index) => ({
    id: `m${index + 1}`,
    thread: 't1',
    seq: index + 1,
    parts: [{ _tag: 'Text', text: `message ${index} `.repeat(20) }],
    author: { id: 'local', kind: 'human', installation: null },
    onBehalfOf: null,
    correlationId: `c${index}`,
    at: index,
  }))

  const webModel = openThread(ThreadViewPart.init().model, 't1', 'Long', undefined)
  const web = timed(rounds, () =>
    ThreadViewPart.update(webModel, { _tag: 'ReceivedMessages', event: { _tag: 'Snapshot', thread: 't1', messages, cursor: count } }),
  )

  const tuiModel = {
    ...TuiModel.initial({ width: 120, height: 40, channel: 'local' }),
    connection: 'ready' as const,
    me: 'local',
    selected: 't1',
    messages: [],
  }
  const tui = timed(rounds, () => step(tuiModel, { _tag: 'Messages', thread: 't1', event: { _tag: 'Snapshot', thread: 't1', messages, cursor: count } }, []))

  return { row: 'SNAP1', messages: count, rounds, web, tui }
})

await Effect.runPromise(
  program.pipe(
    Effect.flatMap(report => Console.log(JSON.stringify(report))),
    Effect.provide(NodeServices.layer),
  ),
)
