import { Host } from '@maocode/host'
import { Effect, Path } from 'effect'
import { type Check, type CheckContext, CheckFailure, Checks } from '../check.ts'
import { Commands } from '../command.ts'

/**
 * The `verify-maocode` skill's own two proofs as periodic checks: the feature map still matches the operation registry,
 * and one scratch instance goes up, is driven from the CLI and the browser, and comes down with nothing left. Both run
 * `verification/src/scratch/main.ts` as a shell would and spend nothing (scripted model, sealed environment).
 */
const scratchCommand = (options: { readonly context: CheckContext; readonly args: ReadonlyArray<string>; readonly timeoutMs: number }) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const result = yield* Commands.run({
      command: (yield* Host).execPath,
      args: [path.join(options.context.repoRoot, 'verification', 'src', 'scratch', 'main.ts'), ...options.args],
      cwd: options.context.repoRoot,
      timeoutMs: options.timeoutMs,
    })
    if (result.exitCode !== 0)
      return yield* new CheckFailure({
        message: `scratch ${options.args.join(' ')} exited ${result.exitCode}`,
        hint: `Run \`node verification/src/scratch/main.ts ${options.args.join(' ')}\` and fix what it names.`,
        evidence: Checks.tail(result.stdout, result.stderr),
      })
    return result
  })

export const featureMap: Check = {
  id: 'scratch/map',
  title: 'The verify-maocode feature map lists every registered operation and every evidence path resolves',
  cost: 'none',
  ledger: 'X-14',
  requires: {},
  run: context =>
    // Three CLI boots with every built-in on: about a minute on a loaded machine.
    Effect.map(scratchCommand({ context, args: ['map', '--check'], timeoutMs: 240_000 }), result =>
      Checks.passed(result.stdout.trim().replace(/^✓ /u, ''), Checks.quote(result.stdout, 2)),
    ),
}

export const smoke: Check = {
  id: 'scratch/smoke',
  title:
    'One scratch instance: up, doctor, a scripted turn whose tool call writes a file, the same thread resumed in a second `mao` process, web desktop + phone shots, clean teardown',
  cost: 'none',
  slow: true,
  ledger: 'X-14',
  requires: { note: 'Playwright Chromium (`pnpm exec playwright install chromium`)' },
  run: context =>
    // A cold Vite start plus Chromium: 90 s here, up to the 180 s ready bound on a loaded machine.
    Effect.map(scratchCommand({ context, args: ['smoke'], timeoutMs: 420_000 }), result => {
      const evidence = /evidence: (\S+)/u.exec(result.stdout)?.[1] ?? 'verification/results/scratch/'
      return Checks.passed(`every step and the teardown passed; evidence in ${evidence}`, Checks.tail(result.stdout, '', 4))
    }),
}
