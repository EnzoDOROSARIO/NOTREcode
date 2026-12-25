import { Schema } from 'effect'

/** What a thread's browser accepts beyond its own switch: the adapter it drives and where a profile may live. */
const AgentBrowserConfig = Schema.Struct({
  adapter: Schema.optionalKey(Schema.Literal('playwright')).annotate({
    description: 'The browser engine the sidecar drives. One adapter today: playwright.',
  }),
  profileRoot: Schema.optionalKey(Schema.String).annotate({
    description: 'The directory the per-thread Chromium profiles are made in. System temp by default; a browser people sign in to is refused.',
  }),
})
type AgentBrowserConfig = typeof AgentBrowserConfig.Type

/**
 * The `agent-browser` built-in entry, as data (`browser.*`). Off by default: a browser is a process and machine time
 * this installation chooses to spend, and the isolation the plan owes (OS sandbox, egress and portal grants) is not
 * proven yet. `notre plugins enable agent-browser` turns it on.
 */
export const agentBrowserBuiltin = {
  id: 'agent-browser',
  description:
    'A browser per thread: agents open a page, read it as roles, names and refs, click and fill it, and read its console, requests and screenshots, in a fresh Chromium profile this machine starts.',
  enabledByDefault: false,
  config: AgentBrowserConfig,
  personSettings: ['enabled'],
  manifest: {
    name: 'Browser',
    tags: ['agents'] as const,
    area: 'models' as const,
    requires: { plugins: ['threads'] },
    capabilities: { operations: ['browser.*'], permissions: ['process'] as const },
  },
  // Imported lazily: a boot with the entry off never evaluates the plugin, its driver or its sidecar.
  load: async (config: AgentBrowserConfig) => {
    const { browserPlugin } = await import('./plugin.ts')
    return [browserPlugin({ enabled: true, ...config })]
  },
}
