import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Codec, ReplayMalformed, type ReplayManifest, replayFormatVersion } from '@notrecode/replay'
import { Cause, Effect, Exit, Option, Queue, Schema } from 'effect'
import * as Terminal from 'effect/Terminal'
import { ReplayUnsettled } from '@notrecode/replay-plugin/tui/divergence'
import { startTuiRecording } from '@notrecode/replay-plugin/tui/recorder'
import { openTuiReplay } from '@notrecode/replay-plugin/tui/viewer'
import { tuiReplayOperations } from '@notrecode/replay-plugin/tui-scene'
import { tuiLoop } from '../src/loop-host.ts'

/**
 * An archive nothing can be drawn from, and a recording that never quiesced: both are the person's file or session
 * going wrong, not a defect in this build. Each answers with a tagged error on the channel a caller already handles —
 * `openTuiReplay` fails with `ReplayMalformed`, `settled` with `ReplayUnsettled` — and each hint names the one next step,
 * so neither ends in a defect a caller cannot catch or in a message with nothing to do about it.
 */

/** The manifest a TUI writes, with no record after it: an export that captured nothing. */
const manifest: ReplayManifest = {
  kind: 'manifest',
  formatVersion: replayFormatVersion,
  recordVersion: 1,
  producer: { name: 'replay-empty-archive' },
  surface: 'tui',
  idScheme: 'recorded',
  seed: 0,
  wallOriginMillis: 0,
  monotonicOriginNanos: 0,
  capturePolicy: { version: 1, projectors: [] },
}

const emptyArchive = Codec.encodeArchive([manifest, { kind: 'footer', status: 'complete', seq: 0, digest: 'f'.repeat(64) }])

/** A terminal whose input has already ended: the viewer can only fail, never wait for a key nobody will press. */
const endedTerminal = Effect.gen(function* () {
  const input = yield* Queue.bounded<Terminal.UserInput, Cause.Done>(1)
  yield* Queue.end(input)

  return Terminal.make({
    columns: Effect.succeed(80),
    rows: Effect.succeed(24),
    size: Effect.die('a replay viewer reads no terminal size'),
    readInput: Effect.succeed(input),
    readLine: Effect.never,
    display: () => Effect.void,
  })
})

describe('a replay archive with nothing to draw', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect('opening it fails with ReplayMalformed, not a defect', () =>
      Effect.gen(function* () {
        const terminal = yield* endedTerminal
        const exit = yield* openTuiReplay({
          loop: tuiLoop,
          archive: emptyArchive,
          name: 'empty.notrereplay',
          color: '256',
          operations: tuiReplayOperations,
        }).pipe(Effect.provideService(Terminal.Terminal, terminal), Effect.exit)
        assert.isTrue(Exit.isFailure(exit), 'an export that captured nothing does not open as a viewer')
        if (Exit.isSuccess(exit)) return
        const error = Cause.findErrorOption(exit.cause)
        assert.isTrue(Option.isSome(error), 'the failure belongs to the typed channel: a caller must be able to catch it')
        if (Option.isNone(error)) return
        assert.isTrue(Schema.is(ReplayMalformed)(error.value), 'an export that captured nothing is a malformed archive, not a defect')
        if (!Schema.is(ReplayMalformed)(error.value)) return
        assert.strictEqual(error.value.line, 0, 'there is no line to blame: the archive holds no record at all')
        assert.include(error.value.reason, 'no record', 'the reason says what is missing')
        assert.include(error.value.hint, 'export', 'the hint names the one next step: export the session again')
      }),
    )
  })
})

describe('a recording that never quiesced', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect('settling past its budget fails with ReplayUnsettled, not a defect', () =>
      Effect.gen(function* () {
        const recording = yield* startTuiRecording({
          size: { columns: 80, rows: 24 },
          projectors: [],
          producer: { name: 'replay-empty-archive' },
        })
        // A zero budget: the wait checks once and gives up, so nothing here depends on a clock.
        const exit = yield* recording.settled({ timeoutMs: 0 }).pipe(Effect.exit)
        assert.isTrue(Exit.isFailure(exit), 'a session that never settled is not exported as if it had')
        if (Exit.isSuccess(exit)) return
        const error = Cause.findErrorOption(exit.cause)
        assert.isTrue(Option.isSome(error), 'the failure belongs to the typed channel: a caller must be able to catch it')
        if (Option.isNone(error)) return
        assert.isTrue(Schema.is(ReplayUnsettled)(error.value), 'a session that never settled is a tagged failure, not a defect')
        if (!Schema.is(ReplayUnsettled)(error.value)) return
        assert.include(error.value.hint, 'Stop the session, then export it again', 'the hint names the one next step')
      }),
    )
  })
})
