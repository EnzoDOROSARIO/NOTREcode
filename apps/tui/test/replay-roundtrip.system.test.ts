import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { localConnection } from '@notrecode/sdk'
import { Deferred, Effect, Fiber, Stream } from 'effect'
import * as Terminal from 'effect/Terminal'
import { startTuiRecording } from '@notrecode/replay-plugin/tui/recorder'
import { tuiReplayOperations as operations, tuiReplayProjectors as projectors } from '@notrecode/replay-plugin/tui-scene'
import { openTuiReplay, viewerControls } from '@notrecode/replay-plugin/tui/viewer'
import { runTui } from '../src/runtime.ts'
import { demoPlugin, makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { loopFrame, tuiLoop } from '../src/loop-host.ts'

/**
 * The product round trip, at the surfaces a person uses: a short session is driven through the real TUI loop (a real
 * kernel, a real SQLite home), recorded by the same recorder `notre replay record` runs, written, then opened in the TUI
 * player `notre replay play` shows. The player must draw the recording's own frames — the same text, in the same order,
 * with the same bytes the session wrote — so a replay cannot drift from the session it came from. Nothing here reads a
 * fixture: the archive is produced by this test, which is what makes it a round trip rather than a fixture check.
 */

const settled = (seen: Seen) => seen.model.run === null

/** A short session: one prompt, one scripted answer, the first frame and the last one. */
const recordSession = Effect.gen(function* () {
  const home = yield* scratchHome({
    plugins: { builtin: { 'agent-loop': { config: { agents: [{ id: 'default', tools: [], approvalMode: 'ask' }] } } } },
  })
  const gate = yield* Deferred.make<void>()
  const live = localConnection({
    home,
    project: null,
    capabilities: ['models', 'agent-loop'],
    plugins: [demoPlugin(gate)],
    scripted: [{ text: ['Replayed ', 'exactly.'] }],
  })
  yield* Effect.addFinalizer(() => live.close)
  const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
  const frames = yield* makeFrames
  const recording = yield* startTuiRecording({
    size: { columns: 80, rows: 24 },
    projectors,
    producer: { name: 'notre tui', revision: 'test' },
    seed: 11,
  })
  yield* runTui({
    connection: recording.connection(live),
    color: '256',
    input: Stream.fromQueue(term.rawInput),
    onMessage: recording.onMessage,
    onFrame: (frame, model, bytes) => Effect.andThen(recording.onFrame(loopFrame(frame, bytes)), frames.onFrame(frame, model)),
  }).pipe(Effect.provideService(Terminal.Terminal, term.terminal), Effect.forkScoped)

  yield* frames.until(seen => seen.model.connection === 'ready' && seen.text.includes('no threads yet'))
  yield* term.bytes('Say it plainly')
  yield* term.bytes('\r')
  yield* frames.until(seen => seen.text.includes('Replayed exactly.') && settled(seen), { timeoutMs: 20_000 })
  // A recording that ended inside a call would replay to a different last frame: settle first, then write.
  yield* recording.settled({ timeoutMs: 15_000 })

  const recorded = yield* recording.frames
  const outcome = yield* recording.finish({ durationMillis: 0 })
  assert.strictEqual(outcome.kind, 'written', 'the capture finished')
  if (outcome.kind !== 'written') return yield* Effect.die(new Error('the capture was refused'))

  return { archive: outcome.bytes, frames: recorded }
})

describe('replay: record then play', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect(
      'a recorded session opens in the player on its own frames, and twice in a row draws the same ones',
      () =>
        Effect.gen(function* () {
          const session = yield* recordSession
          assert.isAtLeast(session.frames.length, 2, 'the session drew more than the frame it started on')

          const play = (name: string) =>
            Effect.gen(function* () {
              const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
              const fiber = yield* Effect.forkScoped(
                openTuiReplay({ loop: tuiLoop, archive: session.archive, name, color: '256', operations }).pipe(
                  Effect.provideService(Terminal.Terminal, term.terminal),
                ),
              )
              // `end` paints every frame from the first, so the terminal receives the whole recording in order.
              yield* term.press(viewerControls.last, viewerControls.quit)
              const viewer = yield* Fiber.join(fiber)

              return { frames: viewer.frames, written: term.output.join('') }
            })

          const first = yield* play('recorded.notrereplay')
          const second = yield* play('recorded.notrereplay')

          // The player ends on the conversation the session ended on: the thread it created, the prompt it typed and
          // the answer it received. The one cell a replay cannot reproduce is the author label: a capture carries no
          // identity, so the player reads as a viewer (`replayViewer`) where the live loop knew who typed.
          const last = first.frames.at(-1)?.text ?? ''
          assert.include(last, '● Say it plainly', 'the player draws the thread the session created')
          assert.include(last, 'Replayed exactly.', 'and the answer the session received')
          // The fold paints a frame per state it enters and the live loop coalesces paints a terminal never saw, so the
          // player never holds fewer states than the recording — a skip would be the replay losing one.
          assert.isAtLeast(first.frames.length, session.frames.length, 'the player drew at least the frames the session drew')
          // Two plays of one archive agree, so a replay is a reading of the file and not of the run that made it.
          assert.deepStrictEqual(
            second.frames.map(frame => frame.text),
            first.frames.map(frame => frame.text),
            'the second play drew the same frames as the first',
          )
          assert.deepStrictEqual(
            second.frames.map(frame => frame.bytes),
            first.frames.map(frame => frame.bytes),
            'and the same bytes',
          )
          // What a terminal received carries the session's own answer: the content came through the player, not around it.
          assert.include(first.written, 'Replayed exactly.', 'the recorded answer reached the terminal through the player')
        }),
      // Justified: a real kernel, a real SQLite home, a recorded session and two player runs on a shared machine.
      120_000,
    )
  })
})
