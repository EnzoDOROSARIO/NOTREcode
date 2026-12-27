import { Schema } from 'effect'

const config = Schema.Struct({
  pollMinutes: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(30))).annotate({
    description: 'Minutes between tracker requests, at least 30. Defaults to 30.',
  }),
  windowHours: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))).annotate({
    description: 'Hours before an announced regular reset when opted-in accounts may use their remaining plan. Defaults to 12.',
  }),
})

export const codexResetsBuiltin = {
  id: 'codex-resets',
  description: 'Check unofficial Codex reset announcements at https://codex-resets.com/ without sending account details.',
  enabledByDefault: false,
  personSettings: ['enabled', 'windowHours'],
  config,
  manifest: { capabilities: { operations: ['codex-resets.*'] }, area: 'models' as const, tags: ['integrations'] as const },
  load: async (options: typeof config.Type) => {
    const { codexResetsPlugin } = await import('./plugin.ts')
    return [codexResetsPlugin(options.pollMinutes ?? 30, options.windowHours ?? 12)]
  },
}
