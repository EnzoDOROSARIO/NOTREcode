import type { GeneratedCommand } from './plan.ts'

/**
 * The words a slash line adds after a generated command's path, split into flags, positionals, `--input` and `--yes` for
 * `callGenerated`: the REPL's one grammar for a table command and a plugin's `/` command alike. `undefined`: a flag the
 * command does not take, a flag without its value, or one argument too many.
 */
export const generatedArgv = (command: GeneratedCommand, words: ReadonlyArray<string>) => {
  const values: Array<unknown> = command.fields.map(() => undefined)
  const positionals: Array<string | ReadonlyArray<string> | undefined> = command.positionals.map(() => undefined)
  let input: string | undefined
  let yes = false
  let argument = 0
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index] ?? ''
    if (word === '--input') {
      input = words[index + 1]
      index += 1
      continue
    }
    if (word === '--yes') {
      yes = true
      continue
    }
    if (word.startsWith('--')) {
      const [flag = '', inline] = word.slice(2).split('=')
      const field = command.fields.findIndex((each, position) => each.flag === flag || ((command.flagAliases[each.flag] ?? []).includes(flag) && position >= 0))
      if (field === -1) return undefined
      const value = inline ?? words[(index += 1)]
      if (value === undefined) return undefined
      values[field] = value
      continue
    }
    const positional = command.positionals[argument]
    if (positional === undefined) return undefined
    if (positional.variadic) {
      positionals[argument] = [...(positionals[argument] ?? []), word]
      continue
    }
    positionals[argument] = word
    argument += 1
  }
  return { values, positionals, input, yes }
}
