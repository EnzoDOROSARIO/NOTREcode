import { Schema } from 'effect'
import { FeatureStatus, type Source, Source as SourceSchema } from './contracts.ts'

/** The projects watched by default. Every path can be overridden through `sources`; a missing path becomes a warning. */
export const defaultSources: ReadonlyArray<Source> = [
  {
    id: 't3code',
    name: 't3code',
    repo: 'https://github.com/pingdotgg/t3code.git',
    localPath: '~/.references/t3code',
    docs: ['README.md', 'docs/README.md', 'docs/user', 'docs/orchestration-v2'],
    packageDirs: ['apps', 'packages'],
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    repo: 'https://github.com/anomalyco/opencode.git',
    localPath: '~/.references/opencode',
    docs: ['README.md'],
    packageDirs: ['packages', 'packages/core/src'],
    help: [{ command: 'opencode', args: ['--help'] }],
  },
  {
    id: 'dsh',
    name: 'DSH',
    localPath:
      '~/.local/share/pnpm/global/v11/f168-18e759269c376b78-0/node_modules/.pnpm/@deepseek-ai+dsh-harness-dev-context@0.2.2-rc.2_@deepseek-ai+cordis@4.1.0_@deepseek-ai+_b18c3472807daeb7b82fb5fb158c59fc/node_modules/@deepseek-ai',
    docs: ['cordis/README.md', 'dsh-agent/README.md', 'dsh-harness-dev-context/README.md', 'dsh-session/README.md', 'dsh-system-prompt/README.md'],
    packageDirs: ['.', '~/.dsh/plugins'],
  },
  {
    id: 'dshfiles',
    name: 'dshfiles',
    repo: 'https://github.com/astahmer/dshfiles.git',
    localPath: '~/dev/dshfiles',
    // `docs/` holds competitor research whose headings name other projects' features; the plugin list is the evidence.
    docs: ['README.md', 'DESIGN.md'],
    packageDirs: ['plugins', 'tooling'],
  },
  {
    id: 'pi',
    name: 'pi',
    repo: 'https://github.com/badlogic/pi-mono.git',
    docs: ['README.md', 'packages/coding-agent/README.md'],
    packageDirs: ['packages'],
    help: [{ command: 'pi', args: ['--help'] }],
  },
  {
    id: 'claude-code',
    name: 'Claude Code',
    repo: 'https://github.com/anthropics/claude-code.git',
    docs: ['README.md'],
    changelog: 'CHANGELOG.md',
    help: [{ command: 'claude', args: ['--help'] }],
  },
  {
    id: 'codex',
    name: 'Codex',
    repo: 'https://github.com/openai/codex.git',
    localPath: '~/.references/codex',
    docs: ['README.md', 'codex-rs/README.md', 'codex-rs/config.md'],
    packageDirs: ['codex-rs'],
    help: [{ command: 'codex', args: ['--help'] }],
  },
]

/** A hand-checked status that replaces the built-in curated one (or fills a gap) for one feature × project. */
export const CuratedOverride = Schema.Struct({
  feature: Schema.String,
  /** A source id, or `maocode` for the `ours` column. */
  project: Schema.String,
  status: FeatureStatus,
  evidence: Schema.String,
})
export type CuratedOverride = typeof CuratedOverride.Type

/**
 * `plugins.builtin.watchtower.config`. Everything has a default; the model summary is the one part that spends money,
 * so it is off until `summarize.enabled` is set.
 */
export const WatchtowerOptions = Schema.Struct({
  sources: Schema.optionalKey(Schema.Array(SourceSchema)),
  /** Installation home; the git cache lives in `<home>/watchtower/sources`. Default `MAOCODE_HOME`, else `$HOME/.maocode`. */
  home: Schema.optionalKey(Schema.String),
  /** Commits kept per source per scan. Default 50. */
  maxCommits: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_000 }))),
  /** A git or `--help` command still running after this long is killed. Default 60 s. */
  commandTimeoutMs: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
  /** maocode's own checkout, read for the `ours` column next to the live registry (plugin and package READMEs). */
  oursRoot: Schema.optionalKey(Schema.String),
  curated: Schema.optionalKey(Schema.Array(CuratedOverride)),
  summarize: Schema.optionalKey(
    Schema.Struct({
      enabled: Schema.Boolean,
      /** A cheap model; default `deepseek/deepseek-chat`. */
      model: Schema.optionalKey(Schema.String),
      maxOutputTokens: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
    }),
  ),
})
export type WatchtowerOptions = typeof WatchtowerOptions.Type

export const defaultSummaryModel = 'deepseek/deepseek-chat'

/** `watchtowerWeeklyPlugin` configuration. */
export const WeeklyOptions = Schema.Struct({
  /** The weekly run skips when the newest scan is younger than this. Default 7. */
  intervalDays: Schema.optionalKey(Schema.Number.check(Schema.isGreaterThan(0))),
  /** Where the weekly run writes the report, for example `<repo>/COMPARISON.md`. Unset: the report is recorded, not written. */
  reportPath: Schema.optionalKey(Schema.String),
})
export type WeeklyOptions = typeof WeeklyOptions.Type
