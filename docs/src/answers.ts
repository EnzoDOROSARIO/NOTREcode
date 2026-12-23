/** The `notre` commands one docs run reads, by the name of the file `installation.ts` writes each answer to. */
export const answers = {
  operations: ['ops', '--json'],
  contracts: ['ops', 'run', 'operations.contracts', '{}', '--json'],
  exposures: ['ops', 'run', 'tools.exposed', '{}', '--json'],
  all: ['ops', 'run', 'tools.list', '{"scope":"all"}', '--json'],
  commands: ['guide', 'commands', '--json'],
  config: ['config', 'schema', '--json'],
  plugins: ['plugins', 'list', '--json'],
  profiles: ['ops', 'run', 'profiles.list', '{}', '--json'],
} as const satisfies Record<string, ReadonlyArray<string>>

export type AnswerName = keyof typeof answers

/** What the boot with every switch on answers; `config` is read before it, on a boot of its own. */
export const sharedAnswers = ['operations', 'contracts', 'exposures', 'all', 'commands', 'plugins', 'profiles'] as const satisfies ReadonlyArray<AnswerName>

/** Where, in the scratch home, the answers are: apart from the installation's own `config.json`. */
export const answersFolder = 'answers'
