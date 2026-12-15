import { Effect, Fiber, FileSystem, Path } from 'effect'
import * as NodeServices from '@effect/platform-node/NodeServices'
import * as Terminal from 'effect/Terminal'
import { openTuiReplay } from '@notrecode/replay-plugin/tui/viewer'
import { tuiReplayOperations } from '@notrecode/replay-plugin/tui-scene'
import { makeTestTerminal } from '../test/harness.ts'
import { tuiLoop } from '../src/loop-host.ts'

/**
 * Writes `artifacts/replay-player.txt`: the TUI player opened on the committed recording, stepped through like a person
 * would (`space` plays, `end` jumps to the last frame, `q` quits), with the title the terminal showed for each frame. It
 * is the evidence that a recorded session opens offline: regenerate it with
 * `node apps/tui/scripts/replay-transcript.ts` after recording a new fixture, and after any change to a TUI view. The
 * player repaints the recorded messages through the loop that draws the live screen, so a footer or a layout change moves
 * the text of every frame while the archive stays as it was.
 */
const run = Effect.scoped(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = path.join(import.meta.dirname, '..')
    const archive = yield* fs.readFileString(path.join(root, 'test', '__replay__', 'tui-session.notrereplay'))
    const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
    const fiber = yield* Effect.forkScoped(
      openTuiReplay({ loop: tuiLoop, archive, name: 'tui-session.notrereplay', color: '256', operations: tuiReplayOperations }).pipe(
        Effect.provideService(Terminal.Terminal, term.terminal),
      ),
    )
    yield* term.press('space', 'space', 'end', 'home', 'right', 'q')
    const viewer = yield* Fiber.join(fiber)
    // A frame's own cells plus the title the terminal showed: what a person read, in the order the player drew it.
    // oxlint-disable-next-line eslint/no-control-regex -- an OSC title is terminated by BEL
    const titles = [...term.output.join('').matchAll(/\u001b\]0; (.*?)\u0007/gu)].map(match => match[1] ?? '')
    const drawn = viewer.frames.map(frame => `--- frame ${frame.index} ${frame.width}x${frame.height}\n${frame.text}`)
    const titleLines = titles.map(title => `  ${title}`).join('\n')
    yield* fs.writeFileString(path.join(root, 'artifacts', 'replay-player.txt'), `${drawn.join('\n\n')}\n\n--- titles the player drew\n${titleLines}\n`)
    yield* Effect.sync(() => console.log(`wrote artifacts/replay-player.txt: ${viewer.frames.length} frames`))
  }),
)

Effect.runPromise(run.pipe(Effect.provide(NodeServices.layer))).catch(error => {
  console.error(error)
  process.exitCode = 1
})
