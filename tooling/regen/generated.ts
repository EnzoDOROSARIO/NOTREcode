import { pluginIslandsFile } from '../plugin-islands/generate.ts'
import { surfaceFiles } from '../plugin-surfaces/generate.ts'

/**
 * The generated files, as one list every tool reads. `regen` writes them from source, the land tool restores them from
 * main and CI proves them current with `regen --check`. A listed file is never merged by hand: a file holding conflict
 * markers is regenerated, the way pnpm rebuilds its lockfile.
 */

/** One generator: the files it owns, the command that rewrites them from source, and its cheap staleness check. */
export interface Generated {
  /** What `--only` accepts and what a log line names. */
  readonly name: string
  /** Repository-relative files this generator owns; the land tool restores exactly these from main. */
  readonly paths: ReadonlyArray<string>
  /**
   * argv that rewrites the files from source. `node` runs through the interpreter running `regen` (a PATH lookup can
   * stall under Nix shims); `{root}` is the tree being regenerated, a scratch directory for tests.
   */
  readonly regenerate: (root: string) => ReadonlyArray<string>
  /** argv that exits non-zero while a file is stale, when the generator has a cheap check. */
  readonly verify?: (root: string) => ReadonlyArray<string>
  /** Where the command runs: `root` for a tool reading its own tree (pnpm's lockfile), the checkout for this repo's scripts. */
  readonly cwd?: 'root' | 'checkout'
}

const operationsFile = 'packages/sdk/src/generated/operations.ts'

export const generated: ReadonlyArray<Generated> = [
  {
    name: 'pnpm-lock',
    paths: ['pnpm-lock.yaml'],
    // pnpm ignores a lockfile it cannot parse and re-resolves it from the manifests: no marker parsing, no merge.
    regenerate: () => ['pnpm', 'install', '--lockfile-only', '--prefer-offline'],
    cwd: 'root',
  },
  {
    name: 'packages/sdk',
    paths: [operationsFile],
    regenerate: root => ['node', 'packages/sdk/src/bin/sdk-gen.ts', '--out', `${root}/${operationsFile}`],
    verify: root => ['node', 'packages/sdk/src/bin/sdk-gen.ts', '--out', `${root}/${operationsFile}`, '--check'],
  },
  {
    name: 'docs/reference',
    paths: ['docs/reference/commands.md', 'docs/reference/config.md', 'docs/reference/operations.md'],
    regenerate: root => ['node', 'docs/src/main.ts', 'reference', '--reference-dir', `${root}/docs/reference`],
    verify: root => ['node', 'docs/src/main.ts', 'check', '--reference-dir', `${root}/docs/reference`],
  },
  {
    name: 'plugin-islands',
    paths: [pluginIslandsFile],
    regenerate: root => ['node', 'tooling/plugin-islands/main.ts', root],
    verify: root => ['node', 'tooling/plugin-islands/main.ts', root, '--check'],
  },
  {
    name: 'plugin-surfaces',
    paths: surfaceFiles,
    regenerate: root => ['node', 'tooling/plugin-surfaces/main.ts', root],
    verify: root => ['node', 'tooling/plugin-surfaces/main.ts', root, '--check'],
  },
  {
    name: 'cli-exposed',
    paths: ['apps/cli/src/exposed/builtin-operations.gen.ts'],
    regenerate: root => ['node', 'tooling/cli-exposed-snapshot/main.ts', root],
    verify: root => ['node', 'tooling/cli-exposed-snapshot/main.ts', root, '--check'],
  },
]

/** Every generated path, for a tool that restores them (the land script) or lints them. */
export const generatedPaths: ReadonlyArray<string> = generated.flatMap(entry => entry.paths)

/**
 * A line that opens a conflict section: git's diff3 (`<<<<<<<`, `=======`, `>>>>>>>`) and jj's diff and snapshot styles
 * (`%%%%%%%`, `+++++++`, `-------`, `|||||||`). Seven markers, as both tools write them.
 */
const conflictMarker = /^(?:<{7,}|={7,}|>{7,}|\|{7,}|%{7,}|\+{7,}|-{7,})(?: |$)/mu

/** Whether a generated file holds conflict markers: its content is not a result, so it must be regenerated. */
export const isConflicted = (text: string) => conflictMarker.test(text)
