import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Path, Schedule } from 'effect'
import { writeFixtureHome } from '../../../plugins/sessions/test/fixtures.ts'
import { fixtureClis, recordOutput, scratch } from './harness.ts'
import { spawnPty, type PtySession } from './pty.ts'
import { platform } from './shared-server.ts'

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
  'ai-accounts/adopt-logins',
].flatMap(step => ['--skip', step])

/**
 * Waits for a needle the terminal printed after `anchor`. The walk offers the same action label on two steps ("Adopt
 * logins" on both the adoption and the model-source step), so `waitFor` alone would answer the second one with the text
 * of the first; the anchor is the second step's own title. An anchor, not a length read after a key: the walk can draw
 * the next prompt in the same write that answered the key, before any length is read.
 */
const waitAfter = (session: PtySession, anchor: string, needle: string, what: string) =>
  Effect.gen(function* () {
    const after = (seen: string) => {
      const at = seen.indexOf(anchor)
      return at === -1 ? '' : seen.slice(at)
    }
    const found = yield* session
      .text()
      .pipe(
        Effect.map(after),
        Effect.repeat({ schedule: Schedule.spaced('50 millis'), until: seen => seen.includes(needle) }),
        Effect.timeoutOption('60 seconds'),
      )
    if (Option.isNone(found))
      return yield* Effect.fail(
        new Error(
          `${what}: the terminal never printed ${JSON.stringify(needle)} after ${JSON.stringify(anchor)}; saw: ${(yield* session.text()).slice(-2000)}`,
        ),
      )
  })

/**
 * What the terminal received with its control sequences removed: the prompts' colors, cursor moves and the bell are how
 * the prompt draws, not what it said, and the pty turns every newline into a carriage return plus one (`ONLCR`).
 */
const plain = (text: string) =>
  text
    // oxlint-disable-next-line eslint/no-control-regex -- the escape that starts every drawing sequence is the point
    .replace(/\u001b\[[0-9;?]*[A-Za-z]/gu, '')
    .replace(/\r/gu, '')
    // oxlint-disable-next-line eslint/no-control-regex -- the bell a prompt rings on a refused key is the point too
    .replace(/\u0007/gu, '')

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
        yield* terminal.waitFor('Choose what agents may do unasked?', 'the walk offered the approval mode')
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

  it.live(
    'runs a step with its defaults, records Skip, leaves Later for the next run, and a re-run resumes there',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        // A HOME where Claude Code, Codex and OpenCode have been used, so the account steps have something to adopt,
        // and fixture CLIs on PATH so a real install on this machine never decides what the run settles.
        yield* writeFixtureHome(dirs.home)
        yield* fs.makeDirectory(path.join(dirs.home, '.codex'), { recursive: true })
        const bin = yield* fixtureClis({
          root: dirs.root,
          home: dirs.home,
          // None signed in: a signed-in subscription reopens the agent-runtimes step after adoption, and the walk below
          // would then depend on whether the host's OpenCode driver finds the fixture login (it does on Linux).
          profiles: { claude: { loggedIn: false }, codex: { loggedIn: false }, opencode: { loggedIn: false } },
        })
        // python3 and the shell stay reachable: only the CLIs a step probes by name are the fixtures (they come first).
        const environment = {
          HOME: dirs.home,
          MAOCODE_HOME: dirs.home,
          PATH: `${bin}:${globalThis.process?.env?.PATH ?? '/usr/bin:/bin'}`,
        }
        let terminals = 0
        const setup = Effect.acquireRelease(
          Effect.gen(function* () {
            terminals += 1
            return yield* spawnPty({
              args: ['setup'],
              cwd: dirs.project,
              env: environment,
              pidFile: path.join(dirs.root, `setup-${terminals}.pid`),
            })
          }),
          session => session.handle.kill({ killSignal: 'SIGKILL' }).pipe(Effect.ignore, Effect.timeoutOption('10 seconds')),
        )

        // First run: Run with its defaults, Skip, Later, then quit at the prompt the walk reached.
        const first = yield* setup
        yield* first.waitFor('Use the CLI logins already on this machine?', 'the walk offered the first pending step')
        yield* first.type('\r')
        yield* first.waitFor('✓ Adopt logins: claude-default, codex-default, opencode-default', 'the step ran its action with the answers it offers by default')

        yield* waitAfter(first, 'Connect a model (optional)', 'Connect a model?', 'the walk offered the next pending step')
        yield* first.type('j\r')
        yield* first.waitFor('skipped (mao setup --unskip harness/model-source offers it again)', 'Skip recorded the choice instead of running the step')

        yield* first.waitFor('Pick a default model?', 'the walk offered the step after the skipped one')
        yield* first.type('jj\r')
        yield* first.waitFor('· left for later', 'Later left the step for the next run')

        yield* first.waitFor('Choose what agents may do unasked?', 'the walk reached the step after the one left for later')
        yield* first.type('\u0003')
        yield* first.waitFor('error: setup stopped', 'Ctrl-C on a prompt quit the walk instead of the terminal dying')
        yield* first.waitFor('Run `mao setup` again to continue where you left off', 'the quit names the one next action')
        const quit = yield* first.exitWithin('15 seconds')
        assert.isTrue(Option.isSome(quit), 'the terminal left after the quit')
        const walked = yield* first.text()

        // Second run on the same home: Skip held, Later did not, so the walk resumes at the step it left.
        const second = yield* setup
        yield* second.waitFor('↷ Connect a model (skipped)', 'the re-run listed the skipped step as a skip rather than offering it')
        yield* second.waitFor('Pick a default model?', 'the re-run resumed at the step left for later')
        const resumedAt = yield* second.text()
        assert.notInclude(resumedAt, 'Use the CLI logins already on this machine?', 'a step that ran first time is not offered again')
        assert.notInclude(resumedAt, 'Connect a model (optional)', 'a skipped step is not offered again')
        yield* second.type('\u0003')
        yield* second.waitFor('error: setup stopped', 'the re-run quit where it was told to')
        yield* second.exitWithin('15 seconds')
        const resumed = yield* second.text()

        const replace = [
          [dirs.home, '<home>'],
          [dirs.project, '<project>'],
          [dirs.root, '<scratch>'],
        ] as const
        yield* recordOutput({ name: 'setup-pty-walk', command: 'mao setup', text: plain(walked), replace })
        yield* recordOutput({
          name: 'setup-pty-resume',
          command: 'mao setup  # the same scratch home, after Skip, Later and a quit',
          text: plain(resumed),
          replace,
        })
      }).pipe(Effect.scoped, Effect.provide(platform)),
    180_000,
  )
})
