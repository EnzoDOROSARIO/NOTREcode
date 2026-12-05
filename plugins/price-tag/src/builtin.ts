import { definePlugin, whenLoaded } from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp/contracts'
import { Effect, Schema } from 'effect'

/**
 * The `price-tag` built-in entry, as data (the runtime builds it with its own `builtin()`, `builtin-entries.gen.ts`).
 * Off by default (writing plugins, rule 1): it spends no tokens, but it adds a chip to every composer and an ask to Send.
 */
export const priceTagBuiltin = {
  id: 'price-tag',
  description: 'Quote the next turn before it runs: tokens, price and share of the account window, as a chip in the composer.',
  enabledByDefault: false,
  config: Schema.Struct({}),
  manifest: { area: 'models' as const, name: 'Price tag', capabilities: { operations: ['usage.quote'] } },
  // The plugin stays lazily imported: a boot never evaluates it until the entry is enabled.
  load: async () => {
    const { priceTagPlugin } = await import('./plugin.ts')
    const { usageQuote } = await import('./contracts.ts')
    const plugin = priceTagPlugin()
    const exposure = whenLoaded(exposeTools({ name: 'price-tag', entries: [{ _tag: 'Tool', operation: usageQuote.id }] }))
    return [definePlugin({ ...plugin, setup: plugin.setup.pipe(Effect.map(contributions => [...contributions, exposure])) })]
  },
}
