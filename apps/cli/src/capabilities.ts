/**
 * Optional capabilities, each a built-in entry a command can turn on; runs, threads, usage and decisions always come from
 * the runtime. Imports nothing, so a command that reads the ids never loads the profile. `processes` also switches its
 * supervisor and the terminal; `config` is the entry every profile appends last.
 */
export const capabilities = [
  'models',
  'tools',
  'instructions',
  'memory',
  'workspace-jj',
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

/** The built-in entries one capability switches. */
export const entriesOf = (capability: Capability): ReadonlyArray<string> =>
  capability === 'processes' ? ['processes', 'processes-supervisor', 'terminal'] : [capability]
