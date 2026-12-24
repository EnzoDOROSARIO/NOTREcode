import { Outside } from './outside.ts'

/** Source files the root tsconfig's `include` does not list, and why. */
interface Exception {
  /** Written like an `include` entry: a file or a folder, and `*` stays inside one name. */
  readonly entry: string
  readonly reason: string
}

/** Their type errors are being fixed; each entry moves to the `include` list of `tsconfig.json` when its folder is clean. */
const pending: ReadonlyArray<string> = [
  'apps/cli/*.ts',
  'packages/sdk/*.ts',
  'plugins/ai-accounts/*.ts',
  'plugins/models/*.ts',
  'tooling/*.ts',
  'tooling/antislop',
  'tooling/audit',
  'tooling/caps-ratchet',
  'tooling/capture-freshness',
  'tooling/check-changed',
  'tooling/ci-circleci',
  'tooling/ci-provider',
  'tooling/cli-exposed-snapshot',
  'tooling/dependency-pins',
  'tooling/fan-in',
  'tooling/heavy-queue',
  'tooling/install-check',
  'tooling/knip',
  'tooling/lint-all',
  'tooling/lint-changed',
  'tooling/migration-guard',
  'tooling/obvious',
  'tooling/plan-truth',
  'tooling/plans-check',
  'tooling/plugin-boundaries',
  'tooling/plugin-contracts',
  'tooling/plugin-islands',
  'tooling/plugin-surfaces',
  'tooling/preflight',
  'tooling/release-sign',
  'tooling/test-boot',
  'tooling/toolchain-pin',
  'tooling/url-state-check',
  'tooling/vitest',
  'tooling/whats-new',
  'verification/test',
  'verification/acceptance/support',
  'packages/language-host/examples',
]

/** The same for the benchmarks, which have their own change. */
const benches: ReadonlyArray<string> = ['apps/*/bench', 'packages/*/bench', 'plugins/*/bench', 'poc/*/bench', 'verification/bench']

/** Every exception. The list only shrinks: a new folder goes into the `include` list instead. */
const exceptions: ReadonlyArray<Exception> = [
  {
    entry: 'tooling/antislop/notrecode/fixtures',
    reason: 'planted errors: each file is what a lint rule must report, and several do not typecheck on purpose',
  },
  ...pending.map(entry => ({ entry, reason: 'not listed yet: work item ^tscv8g4p' })),
  ...benches.map(entry => ({ entry, reason: 'benchmarks, not listed yet: work item ^tscv8g4p' })),
]

/** What the compiler reads: TypeScript sources and declarations. */
const isSource = (file: string) => /\.[cm]?tsx?$/u.test(file)

/**
 * The sources no typecheck lists. A file another one imports is checked through that import, but only while the import
 * stands, so it counts as missing too. `missing` has neither an include entry nor an exception; `stale` are the
 * exceptions that hold no unlisted file any more.
 */
const judge = (input: { readonly files: ReadonlyArray<string>; readonly include: ReadonlyArray<string>; readonly exceptions: ReadonlyArray<Exception> }) => {
  const unlisted = input.files.filter(file => isSource(file) && !Outside.listed(file, input.include))
  return {
    missing: unlisted.filter(
      file =>
        !Outside.listed(
          file,
          input.exceptions.map(exception => exception.entry),
        ),
    ),
    stale: input.exceptions.flatMap(({ entry }) => (unlisted.some(file => Outside.listed(file, [entry])) ? [] : [entry])),
  }
}

/** Which sources the whole-repository typecheck leaves out. */
export class Uncovered {
  private constructor() {}

  static readonly exceptions = exceptions
  static readonly isSource = isSource
  static readonly judge = judge
}
