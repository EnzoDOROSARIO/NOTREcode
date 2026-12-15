import { Effect } from 'effect'
import { type Check, Checks } from '../check.ts'
import { Commands } from '../command.ts'

/**
 * `plugins/code-intel/README.md` ships two optional tests (`test/tsrs.system.test.ts`,
 * `test/typescript-server.system.test.ts`) that skip when the server is not installed, so a plain `pnpm test` never proves
 * a real LSP server answered. These checks require the binary, then run that test: skipped here means "this machine
 * cannot prove it", not "no server ever ran".
 */

interface LspOptions {
  readonly id: string
  readonly title: string
  readonly binary: string
  readonly testFile: string
  readonly ledger: string
}

const lsp = (options: LspOptions): Check => ({
  id: options.id,
  title: options.title,
  cost: 'machine',
  ledger: options.ledger,
  requires: { binaries: [options.binary, 'pnpm'] },
  run: context =>
    Effect.gen(function* () {
      const result = yield* Commands.run({
        command: 'pnpm',
        args: ['exec', 'vitest', 'run', options.testFile],
        cwd: context.repoRoot,
        timeoutMs: 180_000,
      })
      yield* Checks.requireThat(result.exitCode === 0, `${options.binary} LSP test exited ${result.exitCode}`, Checks.tail(result.stdout, result.stderr))
      yield* Checks.requireThat(
        /\b1 passed\b|\b2 passed\b/u.test(result.stdout),
        'the test file reported no passing test: it may have skipped its real server',
        Checks.quote(result.stdout, 10),
      )

      return Checks.passed(`a real ${options.binary} server answered the LSP client`, Checks.quote(result.stdout, 8))
    }),
})

export const tsrsLsp = lsp({
  id: 'code-intel/tsrs',
  title: 'Diagnostics come from a real tsrs LSP server after an edit',
  binary: 'tsrs',
  testFile: 'plugins/code-intel/test/tsrs.system.test.ts',
  ledger: 'L1',
})

export const typescriptLanguageServer = lsp({
  id: 'code-intel/typescript-language-server',
  title: 'Diagnostics come from a real typescript-language-server',
  binary: 'typescript-language-server',
  testFile: 'plugins/code-intel/test/typescript-server.system.test.ts',
  ledger: 'L2',
})
