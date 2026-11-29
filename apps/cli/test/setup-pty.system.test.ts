import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Option, Path } from 'effect'
import { scratch } from './harness.ts'
import { spawnPty } from './pty.ts'

/**
 * The end of `mao setup` on a terminal (QA 2026-11-29, setup on Linux): a person walked the wizard, left the two
 * required steps for later, and the last thing the run printed was `hint: Do the next one: … Run `mao setup` on a
 * terminal to be walked through them in order` — on a terminal, about the walk they had just finished. The hint the
 * pipe needs (where nothing was walked) is not the hint a terminal gets: there, `mao setup` continues where it stopped.
 */

/** The pty merges stdout and stderr and wraps lines itself, so the text is compared with its spacing and colour gone. */
// A terminal's colour has to match the escape character.
// oxlint-disable-next-line eslint/no-control-regex
const colour = /\u001b\[[0-9;?]*[A-Za-z]/gu
const flat = (text: string) => text.replaceAll(colour, '').replaceAll(/\s/gu, '')

/** Two steps down a three-option `Prompt.Select`, then Enter: the last option, "Later". */
const LATER = '\u001b[B\u001b[B\r'

// The steps this walk does not need, so it stops at the two the person leaves: the run settles them before these.
const skipped = [
  'harness/model-source',
  'harness/first-thread',
  'sessions/session-sources',
  'sessions/import-recent',
  'config/profile',
  'config/own-profile',
  'harness/model-account',
  'harness/serve-web',
].flatMap(step => ['--skip', step])

describe('mao setup on a terminal', () => {
  it.live(
    'ends by saying how to continue here, not how to run it on a terminal',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const terminal = yield* Effect.acquireRelease(
          spawnPty({
            args: ['setup', ...skipped],
            cwd: dirs.project,
            env: { HOME: dirs.home, MAOCODE_HOME: dirs.home, PATH: globalThis.process?.env?.PATH ?? '/usr/bin:/bin' },
            pidFile: path.join(dirs.root, 'setup.pid'),
          }),
          session => session.handle.kill({ killSignal: 'SIGKILL' }).pipe(Effect.ignore, Effect.timeoutOption('10 seconds')),
        )
        yield* terminal.waitFor('Pick a default model', 'the walk offered the model it still needs')
        yield* terminal.type(LATER)
        yield* terminal.waitFor('Set approvals?', 'the walk offered the approval mode')
        yield* terminal.type(LATER)
        // The ending prints in more than one write: the last clause of the hint is written last, so the text is read
        // only once the whole sentence is on the terminal.
        yield* terminal.waitFor('for the whole list', 'the run ended with its one next step and the list command')
        const text = flat(yield* terminal.text())
        // `pty.spawn` always reports 0, so the run's own exit code is `mao setup` piped's to prove; here the terminal
        // only has to say what it did.
        const exit = yield* terminal.exitWithin('60 seconds')
        assert.isTrue(Option.isSome(exit), 'the run ended')
        assert.include(text, flat('setup is not complete: 2 required steps left'), 'both required steps are still owed')
        assert.notInclude(text, flat('Run `mao setup` on a terminal to be walked through'), 'not a walk that already happened')
        assert.include(text, flat('Run `mao setup` again'), 'the hint says what a terminal does next: continue here')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    120_000,
  )
})
