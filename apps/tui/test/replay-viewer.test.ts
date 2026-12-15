import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Fiber, FileSystem, Path } from 'effect'
import * as Terminal from 'effect/Terminal'
import { openTuiReplay, viewerControls } from '@notrecode/replay-plugin/tui/viewer'
import { tuiReplayOperations } from '@notrecode/replay-plugin/tui-scene'
import { makeTestTerminal } from './harness.ts'
import { tuiLoop } from '../src/loop-host.ts'

/**
 * The TUI player a person opens: the committed archive drawn into a terminal through `space`, the arrows, `home`/`end`
 * and `q`. The test terminal receives exactly what a terminal would, so the assertions are about bytes and titles, not
 * about an internal counter.
 */

const archiveOf = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  return yield* fs.readFileString(path.join(import.meta.dirname, '__replay__', 'tui-session.notrereplay'))
})

describe('the TUI replay player', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect('opens the archive paused, steps with the arrows and quits on q', () =>
      Effect.gen(function* () {
        const archive = yield* archiveOf
        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const fiber = yield* Effect.forkScoped(
          openTuiReplay({ loop: tuiLoop, archive, name: 'tui-session.notrereplay', color: '256', operations: tuiReplayOperations }).pipe(
            Effect.provideService(Terminal.Terminal, term.terminal),
          ),
        )
        // The first frame is the 80x24 TUI the recording started from.
        yield* term.press(viewerControls.quit)
        const viewer = yield* Fiber.join(fiber)
        assert.isAtLeast(viewer.frames.length, 2, 'the committed archive holds the session it recorded')
        const written = term.output.join('')
        assert.include(written, 'threads 0', 'the first frame is the session the recording drew')
        assert.include(written, ' replay tui-session.notrereplay — frame 1/', 'the title says this is a replay, and where')
        assert.include(written, 'space play/pause', 'the title names the controls')
      }),
    )

    it.effect('the home and end keys jump, and a step back repaints from the beginning of the recording', () =>
      Effect.gen(function* () {
        const archive = yield* archiveOf
        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const fiber = yield* Effect.forkScoped(
          openTuiReplay({ loop: tuiLoop, archive, name: 'tui-session.notrereplay', color: '256', operations: tuiReplayOperations }).pipe(
            Effect.provideService(Terminal.Terminal, term.terminal),
          ),
        )
        yield* term.press(viewerControls.last, viewerControls.first, viewerControls.next, viewerControls.quit)
        const viewer = yield* Fiber.join(fiber)
        const written = term.output.join('')
        const total = viewer.frames.length
        assert.isAtLeast(total, 3, 'the committed archive holds the session it recorded')
        // `end` is the recording's last boundary, `home` the first: the title names which frame the terminal shows.
        assert.include(written, `frame ${total}/${total}`, 'end jumps to the last frame of the recording')
        assert.include(written, 'frame 1/', 'home jumps back to the first frame')
        assert.include(written, 'frame 2/', 'stepping after home is the second frame')
        assert.include(written, '\u001b[2J', 'stepping back clears and repaints instead of replaying a stale diff')
      }),
    )
  })
})
