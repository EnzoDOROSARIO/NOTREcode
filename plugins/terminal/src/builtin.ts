import { Schema } from 'effect'

/**
 * The `terminal` built-in entry, as data: a login shell on a pseudo-terminal the processes supervisor owns (survives
 * reloads and restarts), owner only. On with `processes`: nothing runs until a person opens a terminal.
 */
export const terminalBuiltin = {
  id: 'terminal',
  description: 'A terminal panel: a shell in the thread’s workspace, owned by the processes supervisor so it survives reloads and restarts. Owner only.',
  enabledByDefault: true,
  config: Schema.Struct({}),
  manifest: { area: 'general' as const, tags: ['ui'] as const, requires: { plugins: ['processes'] } },
  load: async () => {
    const { terminalPlugin } = await import('./index.ts')
    return [terminalPlugin()]
  },
}
