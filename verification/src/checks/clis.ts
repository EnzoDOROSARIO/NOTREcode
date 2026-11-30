import { Host } from '@maocode/host'
import { Effect } from 'effect'
import { type Check, Checks } from '../check.ts'
import { Commands } from '../command.ts'

/**
 * Goal rule 7 (subscriptions through the official CLIs) and `plugins/agent-runtimes/README.md`: "no test calls the real
 * CLIs (they spend the user's subscription)". These checks spend the cheapest possible turn — a haiku model, one
 * sentence, no tools — to prove the binary, the flags and the account wiring still work.
 */

export const claudeProbe: Check = {
  id: 'clis/claude-probe',
  title: '`claude -p` answers on the cheap haiku model',
  cost: 'tokens',
  ledger: 'C1',
  requires: { binaries: ['claude'], note: 'needs the Claude Code CLI, signed in' },
  run: () =>
    Effect.gen(function* () {
      const result = yield* Commands.run({
        command: 'claude',
        args: ['-p', 'Reply with exactly: pong', '--model', 'claude-haiku-4-5'],
        timeoutMs: 120_000,
      })
      yield* Checks.requireThat(result.exitCode === 0, `claude -p exited ${result.exitCode}`, Checks.tail(result.stdout, result.stderr))
      yield* Checks.requireThat(
        result.stdout.toLowerCase().includes('pong'),
        'the answer did not contain pong: the CLI answered, but not this prompt',
        Checks.quote(result.stdout),
      )
      return Checks.passed('claude -p answered "pong" on claude-haiku-4-5', Checks.quote(result.stdout, 3))
    }),
}

export const codexProbe: Check = {
  id: 'clis/codex-probe',
  title: '`codex exec` answers in a read-only sandbox',
  cost: 'tokens',
  ledger: 'C2',
  requires: { binaries: ['codex'], note: 'needs the Codex CLI, signed in' },
  run: () =>
    Effect.gen(function* () {
      const directory = yield* Commands.tempDirectory('maocode-verify-codex-')
      const result = yield* Commands.run({
        command: 'codex',
        args: ['exec', '--skip-git-repo-check', '--sandbox', 'read-only', 'Reply with exactly: pong'],
        cwd: directory,
        timeoutMs: 180_000,
      })
      yield* Checks.requireThat(result.exitCode === 0, `codex exec exited ${result.exitCode}`, Checks.tail(result.stdout, result.stderr))
      yield* Checks.requireThat(result.stdout.toLowerCase().includes('pong'), 'the answer did not contain pong', Checks.quote(result.stdout))
      return Checks.passed('codex exec answered "pong" in a read-only sandbox', Checks.quote(result.stdout, 3))
    }),
}

/**
 * The repository path of the opt-in script these checks spawn, named once so the checks, `plans/17` and
 * `verification/test/periodic-scripts.system.test.ts` cannot drift from the file it points at. One script, one opt-in per
 * CLI: each turn is its own check.
 */
export const claudeTurnScript = 'plugins/agent-runtimes/test/smoke.ts'

/**
 * The integration, not just the binary: a whole turn through `@maocode/agent-runtimes` on the real CLI, which is what
 * that script writes (the tool path and the stored session included).
 */
export const claudeRuntimeTurn: Check = {
  id: 'agent-runtimes/claude-turn',
  title: 'A thread turn runs on the real Claude Code CLI',
  cost: 'tokens',
  ledger: 'C3',
  requires: { binaries: ['claude'], note: 'needs the Claude Code CLI, signed in' },
  run: context =>
    Effect.gen(function* () {
      const directory = yield* Commands.tempDirectory('maocode-verify-claude-turn-')
      const result = yield* Commands.run({
        command: (yield* Host).execPath,
        args: [claudeTurnScript],
        cwd: context.repoRoot,
        env: { MAOCODE_SMOKE_CLAUDE: '1', MAOCODE_SMOKE_WORKSPACE: directory },
        timeoutMs: 180_000,
      })
      yield* Checks.requireThat(result.exitCode === 0, `the Claude Code turn exited ${result.exitCode}`, Checks.tail(result.stdout, result.stderr))
      yield* Checks.requireThat(result.stdout.includes('"state": "completed"'), 'the turn did not reach completed', Checks.quote(result.stdout))
      return Checks.passed('a real Claude Code turn reached completed with its output posted', Checks.quote(result.stdout, 6))
    }),
}

/** C4: the same integration on the Codex CLI, which reports no plan windows, so only the turn's outcome is asserted. */
export const codexRuntimeTurn: Check = {
  id: 'agent-runtimes/codex-turn',
  title: 'A thread turn runs on the real Codex CLI',
  cost: 'tokens',
  ledger: 'C4',
  requires: { binaries: ['codex'], note: 'needs the Codex CLI, signed in' },
  run: context =>
    Effect.gen(function* () {
      const directory = yield* Commands.tempDirectory('maocode-verify-codex-turn-')
      const result = yield* Commands.run({
        command: (yield* Host).execPath,
        args: [claudeTurnScript],
        cwd: context.repoRoot,
        env: { MAOCODE_SMOKE_CODEX: '1', MAOCODE_SMOKE_WORKSPACE: directory },
        timeoutMs: 180_000,
      })
      yield* Checks.requireThat(result.exitCode === 0, `the Codex turn exited ${result.exitCode}`, Checks.tail(result.stdout, result.stderr))
      yield* Checks.requireThat(result.stdout.includes('"state": "completed"'), 'the turn did not reach completed', Checks.quote(result.stdout))
      return Checks.passed('a real Codex turn reached completed with its output posted', Checks.quote(result.stdout, 6))
    }),
}
