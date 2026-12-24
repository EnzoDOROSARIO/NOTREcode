import { Outside } from './outside.ts'

/** Source files the root tsconfig's `include` does not list, and why. */
interface Exception {
  /** Written like an `include` entry: a file or a folder, and `*` stays inside one name. */
  readonly entry: string
  readonly reason: string
}

/** The benchmarks: their type errors are being fixed, and each entry moves to the `include` list of `tsconfig.json` when its folder is clean. */
const benches: ReadonlyArray<string> = ['apps/*/bench', 'packages/*/bench', 'plugins/*/bench', 'poc/*/bench', 'verification/bench']

/** Every exception. The list only shrinks: a new folder goes into the `include` list instead. */
const exceptions: ReadonlyArray<Exception> = [
  {
    entry: 'tooling/antislop/notrecode/fixtures',
    reason: 'planted errors: each file is what a lint rule must report, and several do not typecheck on purpose',
  },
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
