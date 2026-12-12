/**
 * Optional capabilities, each a built-in entry a profile can turn on. Runs, threads, usage and decisions always come
 * from the runtime. This module imports nothing: a command that reads the ids never loads the entries (`./builtins.ts`).
 */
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

/**
 * What every server profile turns on: `notre serve` and the CLI's full profile, and the web dev entry a scratch instance
 * serves. One list, so `notre plugins list` on a home names the plugins its server actually loads. `sessions` and
 * `ai-accounts` stay out: a profile opts into them.
 */
export const serverCapabilities: ReadonlyArray<Capability> = [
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
]
