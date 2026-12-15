import { Effect, FileSystem, Path } from 'effect'
import { type Check, CheckFailure, Checks } from '../check.ts'
import { Commands } from '../command.ts'
import { renderReport, rowBroken } from '../plugin-off/matrix.ts'
import { buildBundle, runMatrix } from '../plugin-off/run.ts'

/**
 * PI6, the owner's golden rule of 2026-12-04: any built-in can be turned off, alone or in any combination, and what is
 * left still answers on every surface. The full matrix — the defaults, each enabled built-in alone (with whatever requires
 * it), the pairs of the core plugins and every built-in at once — each in a fresh scratch home driven through `notre
 * --help`, `notre doctor`, `notre serve` and its page in Chromium, `notre mcp serve` and `notre tui`. CI runs five rows of it on
 * every push (`verification/test/plugin-off.system.test.ts`); this is the rest.
 *
 * The report lands in `verification/results/plugin-off/<stamp>.md`; the check fails while any row has a broken surface,
 * which is the state `plans/work/any-plugin-off.md` measures and ranks.
 */
export const anyPluginOff: Check = {
  id: 'plugins/any-off',
  title: 'Every built-in can be turned off, alone or with the core ones, and help, doctor, serve, the page, MCP and the TUI still answer',
  cost: 'machine',
  slow: true,
  ledger: 'PI6',
  requires: {
    platforms: ['linux', 'darwin'],
    binaries: ['python3'],
    note: 'one CLI bundle build, then ~100 scratch installations each booted six ways (about 20 s a row, two rows at a time); Chromium from `pnpm exec playwright install chromium`',
  },
  run: context =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const scratch = yield* Commands.tempDirectory('notrecode-plugin-off-')
      const binaries = yield* buildBundle({ repoRoot: context.repoRoot, directory: scratch })
      const results = yield* runMatrix({ binaries, root: path.join(scratch, 'rows'), concurrency: 2 })
      const report = renderReport(results)
      const directory = path.join(context.repoRoot, 'verification', 'results', 'plugin-off')
      const file = path.join(directory, `${new Date().toISOString().replaceAll(/[:.]/gu, '-')}.md`)
      yield* Commands.asCheck(
        Effect.andThen(fs.makeDirectory(directory, { recursive: true }), fs.writeFileString(file, `${report}\n`)),
        'could not write the matrix report',
      )

      const broken = results.filter(result => rowBroken(result).length > 0)
      const headline = `${results.length} configurations, ${broken.length} with a broken surface; report: ${file}`
      return broken.length === 0
        ? Checks.passed(headline, report.split('\n')[0])
        : Checks.failed(
            new CheckFailure({
              message: headline,
              hint: 'Read the report: each broken surface names what it showed. plans/work/any-plugin-off.md ranks the causes.',
              evidence: Checks.quote(report.split('\n\n').slice(-1)[0] ?? '', 12),
            }),
          )
    }).pipe(Effect.catchTag('PlatformError', error => Effect.fail(new CheckFailure({ message: `the matrix could not run: ${error.message}` })))),
}
