import { Host } from '@maocode/host'
import { Effect } from 'effect'
import { type Check, Checks } from '../check.ts'
import { Commands } from '../command.ts'

/**
 * `plugins/ai-accounts/README.md` Open 6: "**Codex quota against a real login is unverified here.** The app-server
 * framing is verified against codex 0.159.2 on a fresh profile (it answers `authentication required`); on the signed-in
 * `~/.codex` of the development machine the app-server failed to open its state database, independent of maocode."
 * The smoke script already reads both CLIs; these checks run it against the profiles a machine names, so the day a real
 * reading works (or stops working) the report says so.
 */

interface QuotaOptions {
  readonly id: string
  readonly title: string
  readonly binary: string
  readonly profileEnv: string
  readonly kind: 'claude' | 'codex'
  readonly ledger: string
}

const quota = (options: QuotaOptions): Check => ({
  id: options.id,
  title: options.title,
  cost: 'tokens',
  ledger: options.ledger,
  requires: {
    env: [options.profileEnv],
    binaries: [options.binary],
    note: `needs ${options.profileEnv} pointing at a signed-in ${options.kind} profile`,
  },
  run: context =>
    Effect.gen(function* () {
      const result = yield* Commands.run({
        command: (yield* Host).execPath,
        args: ['plugins/ai-accounts/smoke.ts'],
        cwd: context.repoRoot,
        env: { MAOCODE_SMOKE_ACCOUNTS: '1' },
        timeoutMs: 180_000,
      })
      // The smoke prints one JSON report; a CLI that refuses to answer is a finding, not a crash.
      yield* Checks.requireThat(
        result.exitCode === 0,
        `the accounts smoke exited ${result.exitCode}`,
        `${Checks.tail(result.stdout, result.stderr)}\n→ run: MAOCODE_SMOKE_ACCOUNTS=1 node plugins/ai-accounts/smoke.ts`,
      )
      const answer = result.stdout
      yield* Checks.requireThat(
        answer.includes(`"account": "adopted-${options.kind}"`),
        `the smoke did not adopt a ${options.kind} profile: is ${options.profileEnv} right?`,
        Checks.quote(answer),
      )
      yield* Checks.requireThat(
        answer.includes('"state": "known"'),
        `no real ${options.kind} quota reading: the CLI answered unknown (see plugins/ai-accounts README Open 5/6)`,
        Checks.quote(answer, 20),
      )
      return Checks.passed(`a real ${options.kind} quota reading came from the CLI`, Checks.quote(answer, 12))
    }),
})

export const claudeQuota = quota({
  id: 'ai-accounts/claude-quota',
  title: 'Claude Code reports real session and weekly quota windows',
  binary: 'claude',
  profileEnv: 'MAOCODE_SMOKE_CLAUDE_PROFILE',
  kind: 'claude',
  ledger: 'A2',
})

export const codexQuota = quota({
  id: 'ai-accounts/codex-quota',
  title: 'Codex reports a real quota through the app-server probe',
  binary: 'codex',
  profileEnv: 'MAOCODE_SMOKE_CODEX_PROFILE',
  kind: 'codex',
  ledger: 'A3',
})
