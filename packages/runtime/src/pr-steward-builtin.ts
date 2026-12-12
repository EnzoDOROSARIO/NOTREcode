import { Schema } from 'effect'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

const PrStewardConfig = Schema.Struct({
  /** The gh executable when a steward names none. Default `gh`. */
  gh: Schema.optionalKey(Schema.String).annotate({ description: 'The gh executable when a steward names none. Default `gh`.' }),
  /** How often a steward's github.pr trigger polls when it names no interval. Default `2m`. */
  every: Schema.optionalKey(Schema.String).annotate({ description: "How often a steward's github.pr trigger polls when it names no interval. Default `2m`." }),
})

/**
 * The PR steward (`prSteward.*`). Off by default: it wakes agents (model tokens) and runs `gh` on its own. Enable it with
 * `notre plugins enable pr-steward`; it needs the triggers plugin to watch, and threads plus the agent loop to wake.
 */
export const prStewardBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'pr-steward',
    description: 'Watches GitHub PRs for a thread: wakes its agent on review feedback or failing CI, keeps the branch updated, never merges on its own.',
    enabledByDefault: false,
    config: PrStewardConfig,
    manifest: {
      tags: ['vcs', 'integrations', 'agents'],
      area: 'models',
      name: 'PR steward',
      requires: { plugins: ['threads', 'triggers'] },
      capabilities: { operations: ['prSteward.*'], permissions: ['process'] },
    },
    load: async config => [(await loadPlugin('@notrecode/pr-steward')).prStewardPlugin(config)],
  })
