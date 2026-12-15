import { Schema } from 'effect'

const InstructionsConfig = Schema.Struct({
  nativeRules: Schema.optionalKey(Schema.Boolean).annotate({
    description:
      'Native turns also read the global rules file of the harness whose model they run on (~/.claude/CLAUDE.md, ~/.codex/AGENTS.md, ~/.config/opencode/AGENTS.md). Default true.',
    default: true,
  }),
  globalRules: Schema.optionalKey(Schema.Union([Schema.String, Schema.Literal(false)])).annotate({
    description: 'The shared rules file every agent reads. Default ~/.agents/AGENTS.md; another path moves it; false turns it off.',
  }),
})

/** The `instructions` built-in entry, as data: it reads the project's files, so a boot without a project leaves it off. */
export const instructionsBuiltin = {
  id: 'instructions',
  description: 'AGENTS.md, CLAUDE.md and rule discovery for the project.',
  enabledByDefault: true,
  config: InstructionsConfig,
  manifest: { area: 'general' as const, tags: ['agents'] as const },
  load: async (config: typeof InstructionsConfig.Type) => {
    const { instructionsPlugin } = await import('./index.ts')
    const base = { nativeRules: config.nativeRules ?? true }
    if (config.globalRules === undefined) return [instructionsPlugin(base)]
    return [instructionsPlugin({ ...base, globalRules: config.globalRules })]
  },
}
