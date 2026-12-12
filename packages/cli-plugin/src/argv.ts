/**
 * What the words after a command's name parse against: its flags (each an input field, with the other spellings it
 * takes) and its positional arguments in order. A generated `notre` command is one (`apps/cli/src/exposed/plan.ts`), and the
 * TUI builds one from a tool's input schema and `cli` naming, so `notre`, the REPL and the TUI read typed words alike.
 */
interface ArgvShape {
  readonly fields: ReadonlyArray<{ readonly flag: string; readonly key: ReadonlyArray<string> }>
  readonly flagAliases: Readonly<Record<string, ReadonlyArray<string>>>
  readonly positionals: ReadonlyArray<{ readonly field: { readonly key: ReadonlyArray<string> }; readonly variadic: boolean }>
}

/**
 * The words a slash line adds after a generated command's path, split into flags, positionals, `--input` and `--yes` for
 * `callGenerated`: the REPL's one grammar for a table command and a plugin's `/` command alike. `undefined`: a flag the
 * command does not take, a flag without its value, or one argument too many. `preset` names the dotted input fields a
 * plugin command's declared input already sets: their positionals are skipped, so `/fork 12` is `atSeq` after the thread.
 */
const parse = (options: { readonly command: ArgvShape; readonly words: ReadonlyArray<string>; readonly preset?: ReadonlySet<string> }) => {
  const command = options.command
  const words = options.words
  const open = command.positionals.flatMap((positional, index) => (options.preset?.has(positional.field.key.join('.')) === true ? [] : [index]))
  const values: Array<string | undefined> = command.fields.map(() => undefined)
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
    const slot = open[argument]
    const positional = slot === undefined ? undefined : command.positionals[slot]
    if (slot === undefined || positional === undefined) return undefined
    if (positional.variadic) {
      positionals[slot] = [...(positionals[slot] ?? []), word]
      continue
    }
    positionals[slot] = word
    argument += 1
  }
  return { values, positionals, input, yes }
}

/** The one grammar of a command's typed words: `--flag value`, `--flag=value`, `--input <json>`, `--yes`, then positionals. */
export class SlashArgv {
  static readonly parse = parse
}
