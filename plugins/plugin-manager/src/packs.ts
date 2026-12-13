import type { Pack } from './contracts.ts'

/**
 * Packs every installation knows. A pack names plugins (built-ins by id, others with a source) and config presets;
 * `packs.install` applies them in one reload. Saved packs live in `<home>/packs/<name>.json`.
 */
export const builtinPacks: ReadonlyArray<Pack> = [
  {
    name: 'coding-default',
    description:
      'A coding agent on this machine: models, file and shell tools, project instructions, memory, one JJ workspace per thread, checkpoints and the agent loop.',
    plugins: [
      { id: 'models' },
      { id: 'tools' },
      { id: 'instructions' },
      { id: 'memory' },
      { id: 'workspace-jj' },
      { id: 'checkpoints', config: { eachTurn: true } },
      { id: 'agent-loop' },
    ],
  },
  {
    name: 'multiplayer-server',
    description: 'A shared server: threads, durable runs, the attention inbox, usage and guard decisions, and the MCP endpoint for remote callers.',
    plugins: [{ id: 'threads' }, { id: 'runs' }, { id: 'inbox' }, { id: 'usage' }, { id: 'decisions' }, { id: 'mcp', config: { http: { enabled: true } } }],
  },
]
