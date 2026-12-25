/**
 * What each landing gate reads, as data: a base that moves none of a gate's paths leaves its result valid.
 *
 * Beside `gates.ts`, not in it: the test selector takes a module that starts a process and names a folder for a reader of
 * that folder. While these lists stood next to the gate runner, 21 unit files that only load the runner counted as readers of
 * every plan (2026-12-25).
 */

/** What `tsrs --noEmit` and the three lint passes read: a docs-only move cannot invalidate either. */
const codeTrees = [
  'verification/acceptance',
  'verification/evals',
  'deploy',
  'docs/src',
  'docs/test',
  'docs/guide',
  'plugins',
  'apps',
  'packages',
  'poc',
  'verification/src',
  'tooling',
  'vitest.config.ts',
  'tsconfig.json',
  'tsconfig.base.json',
] as const

/** What `oxfmt --check` formats. */
const formattedTrees = ['packages', 'plugins', 'apps', 'verification', 'poc', 'tooling', 'plans', 'deploy', 'README.md', 'AGENTS.md'] as const

/**
 * The repository configuration every gate reads: the dependency set and the workspace catalogs, the workspace layout and
 * the Node pin. None of them is a code tree, and every one of them decides what an installed toolchain is and what a gate
 * therefore finds, so a move through one earns every keyed gate again.
 */
const rootConfig = ['package.json', 'pnpm-workspace.yaml', '.node-version'] as const

/** What `node --run lint` reads on top of the code trees and `rootConfig`: the rule set and the unused-code config. */
const lintConfig = [...rootConfig, '.oxlintrc.json', 'knip.jsonc'] as const

/** What `oxfmt --check` reads on top of the formatted trees and `rootConfig`: the formatter's own configuration. */
const fmtConfig = [...rootConfig, '.oxfmtrc.json'] as const

/**
 * What the generated outputs are generated from: a move that touches none of it leaves the tip's regeneration true. The
 * `tooling` folders are the ones a generator runs or imports; the landing scripts are none of them.
 */
const regeneratedFrom = [
  'packages',
  'apps',
  'plugins',
  'docs',
  'verification',
  'tooling/agents-md',
  'tooling/ci-circleci',
  'tooling/cli-exposed-snapshot',
  'tooling/composition',
  'tooling/gate-cache',
  'tooling/install-check',
  'tooling/land',
  'tooling/plugin-contracts',
  'tooling/plugin-islands',
  'tooling/plugin-surfaces',
  'tooling/regen',
  'tooling/test-boot',
  'tooling/tree-rules',
  'tooling/workspace-cycles',
  'research',
  '.github',
  'README.md',
  'PRINCIPLES.md',
  'AGENTS.md',
  '.gitignore',
  'package.json',
  'pnpm-lock.yaml',
] as const

/** The projects a verification map row and a `features.json` entry can name. */
const registryTrees = ['apps', 'packages', 'plugins', 'verification'] as const

/**
 * The one file both registry gates read for the operations a row may name. Declared by name, never as the `.agents` tree:
 * a skill edit the gates do not read must leave their result valid.
 */
const featureMapFile = ['.agents/skills/verify-notrecode/references/feature-map.md'] as const

/** What `map --check` reads: the registry trees, plus the feature map its rows cite. */
const mapInputs = [...registryTrees, ...featureMapFile] as const

/** `features:check` reads the registries, the feature map, VISION.md and the catalog front matter under `docs/catalog`. */
const featuresInputs = [...registryTrees, ...featureMapFile, 'VISION.md', 'docs/catalog'] as const

/** What `obvious:check` reads: the CLI, plugin and package surfaces, never the registry itself. */
const obviousTrees = ['apps', 'packages', 'plugins'] as const

/** The five budget files `caps-ratchet` compares, and nothing else. */
const budgetFiles = [
  'apps/web/src/bundle-size.ts',
  'packages/sdk/test/browser-bundle-size.test.ts',
  'plugins/docklayout/test/bundle-size.ts',
  'tooling/knip/caps.json',
  'verification/features/caps.json',
] as const

/** The paths each gate declares in `gates.ts`. */
export class GateInputs {
  static readonly codeTrees = codeTrees
  static readonly formattedTrees = formattedTrees
  static readonly rootConfig = rootConfig
  static readonly lintConfig = lintConfig
  static readonly fmtConfig = fmtConfig
  static readonly regeneratedFrom = regeneratedFrom
  static readonly mapInputs = mapInputs
  static readonly featuresInputs = featuresInputs
  static readonly obviousTrees = obviousTrees
  static readonly budgetFiles = budgetFiles
}
