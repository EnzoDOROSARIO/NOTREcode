import { Schema } from 'effect'

/** The directory has no settings yet: its agents are `agent-loop.agents`, and its history bounds are fixed. */
const AgentsOptions = Schema.Struct({})

/**
 * The `agents` built-in entry, as data (the runtime builds it with its own `builtin()`, `builtin-entries.gen.ts`). On by
 * default: it adds five operations, two small tables and the Agents panel, and spends nothing until someone saves an
 * agent or a turn starts. It needs the agent loop (whose agents it edits) with the runs its turns are, and the config
 * built-in (which writes them).
 */
export const agentsBuiltin = {
  id: 'agents',
  description: 'The agent directory: saved @handles with a name, glyph, colour, brief, model and tool preset, and the threads each one ran in.',
  enabledByDefault: true,
  config: AgentsOptions,
  manifest: {
    name: 'Agents',
    requires: { plugins: ['agent-loop', 'runs', 'config'] },
    capabilities: { operations: ['agents.save', 'agents.remove', 'agents.enable', 'agents.threads', 'agents.events'] },
  },
  // The plugin stays lazily imported: a boot never evaluates it until the entry is enabled.
  load: async () => {
    const { agentsPlugin } = await import('./index.ts')
    return [agentsPlugin()]
  },
}
