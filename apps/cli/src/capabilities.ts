/** Optional capabilities, each a built-in entry the CLI can turn on. Runs/threads/usage/decisions always come from the runtime. */
export const capabilities = [
  'models',
  'tools',
  'instructions',
  'memory',
  'workspace',
  'checkpoints',
  'processes',
  'code-intel',
  'agent-loop',
  'config',
  'watchtower',
  'sessions',
  'ai-accounts',
] as const
export type Capability = (typeof capabilities)[number]
