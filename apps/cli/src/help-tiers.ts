import { type AliasTable, commandAliases } from './command-aliases.ts'
import type { CommandEntry } from './command-table.ts'
import { commandGroups, commandTable, everydayGroups } from './command-table.ts'
import { summaryOf } from './exposed/description.ts'
import { leadingSettings } from './exposed/load.ts'
import type { Generated } from './exposed/commands.ts'

/**
 * Tiered help (QA 2026-11-28: `mao --help` listed 136 lines of commands and overwhelmed the person reading it).
 * `mao --help` prints the everyday commands and then names every group; `mao help <group>` and `mao <group> --help`
 * list one group; `mao --help --all` prints the whole tree, which is what an agent or a script wants.
 *
 * Which commands are everyday is data, never a list here: a hand-written command says `featured: true` in the command
 * table (or `everydayGroups` for a group), a plugin says it on its manifest row (`PluginCliCommand.featured`) or on the
 * exposure's `cli` block (`CliNaming.featured`). A featured command below a group makes the group everyday
 * (`mao accounts list` → `accounts`), so a plugin marks one entry point rather than a menu.
 */

/** One everyday command: the words a person types, and the one line the help prints beside it. */
interface EverydayCommand {
  readonly name: string
  readonly summary: string
}

export interface HelpTiers {
  readonly everyday: ReadonlyArray<EverydayCommand>
  readonly groups: ReadonlyArray<string>
  /**
   * The one-letter alias of a word (`threads` → `t`), read from the declaration beside that word: printed beside the name
   * (`threads (t)`), so the screen shows the shorthand without a line per alias.
   */
  readonly aliasOf?: ((name: string) => string | undefined) | undefined
}

/** The root word of a command path: `threads list` → `threads`, `approve` → `approve`. */
const rootOf = (path: string) => path.split(' ')[0] ?? ''

/** Every root word a command answers to, from the declarations alone: the static entries and the generated plan. */
const servedRoots = (options: { readonly entries: ReadonlyArray<CommandEntry>; readonly generated: Generated }): ReadonlySet<string> => {
  const served = new Set<string>()
  for (const entry of options.entries) if (entry.hidden !== true) served.add(rootOf(entry.path))
  for (const command of options.generated.commands) served.add(rootOf(command.path.join(' ')))
  served.delete('')
  return served
}

/**
 * The group words the command table declares that no command answers to: a plugin that is off contributes none of its
 * commands, so its group is a summary with nothing behind it (`traces` while the tracing plugin is disabled, `layout`
 * with no operation behind its summary at all). A summary describes a command; it is no evidence that one exists, so
 * `mao --help` names only the served ones and `runCli` answers these words with the plugin that declares them.
 */
const unservedGroupsOf = (options: {
  readonly entries: ReadonlyArray<CommandEntry>
  readonly groups: Readonly<Record<string, string>>
  readonly generated: Generated
}): ReadonlySet<string> => {
  const served = servedRoots(options)
  return new Set(
    Object.keys(options.groups)
      .map(rootOf)
      .filter(root => root !== '' && !served.has(root)),
  )
}

/** The terminal width the tiered screen wraps at: help is piped as often as it is read, so this is fixed, not measured. */
const width = 100

/**
 * The first sentence of a summary on one line, cut at `width - indent`: the everyday list is a menu, and `setup`'s
 * summary alone is three sentences of flags.
 */
const brief = (summary: string, indent: number): string => {
  const first = summary.replace(/\s+/gu, ' ').trim()
  const end = first.search(/\.(?:\s|$)/u)
  const sentence = end === -1 ? first : first.slice(0, end + 1)
  const room = Math.max(24, width - indent)
  if (sentence.length <= room) return sentence
  // A whole word rather than half of one: the reader scans the left column, not the cut.
  return `${sentence.slice(0, room - 1).replace(/\s+\S*$/u, '')}…`
}

/** Names laid out in the width, comma-free: a wrapped block a reader scans for a word, not one line per group. */
const wrapNames = (names: ReadonlyArray<string>, indent: number): ReadonlyArray<string> => {
  const lines: Array<string> = []
  let line = ''
  for (const name of names) {
    const next = line === '' ? name : `${line} ${name}`
    if (next.length + indent > width && line !== '') {
      lines.push(`${' '.repeat(indent)}${line}`)
      line = name
      continue
    }
    line = next
  }
  if (line !== '') lines.push(`${' '.repeat(indent)}${line}`)
  return lines
}

/**
 * The tiered view of one command table and one generated plan. `entries`, `groups` and the everyday groups are
 * parameters so a test can pin a small table: the CLI passes its own.
 */
export const tiersOf = (options: {
  readonly entries: ReadonlyArray<CommandEntry>
  readonly groups: Readonly<Record<string, string>>
  readonly everydayGroups: ReadonlyArray<string>
  readonly generated: Generated
  /** The aliases this build declares; a test pins a small table, and `helpTiers.render` passes the declared one. */
  readonly aliases?: AliasTable | undefined
}): HelpTiers => {
  const aliases = options.aliases ?? commandAliases.declaredOnly
  /** Root word → the summary its own declaration gave it; the first declaration wins. */
  const declared = new Map<string, string>()
  const declare = (name: string, summary: string) => {
    if (name !== '' && !declared.has(name)) declared.set(name, summary)
  }
  for (const entry of options.entries) if (entry.featured === true) declare(rootOf(entry.path), entry.summary)
  for (const group of options.everydayGroups) declare(group, options.groups[group] ?? '')
  for (const command of options.generated.commands) if (command.exposed.cli?.featured === true) declare(rootOf(command.path.join(' ')), summaryOf(command))

  const everyday = [...declared.entries()]
    // A group's own summary speaks for the group; a featured command's speaks for itself.
    .map(([name, summary]): EverydayCommand => ({ name, summary: options.groups[name] ?? summary }))
    .sort((left, right) => left.name.localeCompare(right.name))

  const known = new Set<string>()
  for (const entry of options.entries) if (entry.hidden !== true) known.add(rootOf(entry.path))
  // A group summary names commands: without one, the word is not a group a reader can reach.
  const unserved = unservedGroupsOf(options)
  for (const path of Object.keys(options.groups)) if (!unserved.has(rootOf(path))) known.add(rootOf(path))
  for (const command of options.generated.commands) known.add(rootOf(command.path.join(' ')))
  for (const name of declared.keys()) known.delete(name)
  known.delete('')

  return { everyday, groups: [...known].sort((left, right) => left.localeCompare(right)), aliasOf: name => aliases.of(name) }
}

/** The `--help` screen: what most people need, then how to reach everything else in one step. */
export const renderEveryday = (tiers: HelpTiers): string => {
  /** A word with its shorthand: `threads (t)`, the one compact way to show an alias beside a name. */
  const spelled = (name: string) => {
    const alias = tiers.aliasOf?.(name)
    return alias === undefined ? name : `${name} (${alias})`
  }
  const lines: Array<string> = [
    'mao: one harness for people and agents',
    '',
    'USAGE',
    '  mao <command> [flags] [<prompt>]',
    '  mao -p "<prompt>"    one headless turn: prints the answer and exits',
    '  mao "<prompt>"       the REPL, on a terminal',
    '  mao t l              shorthand: a word in (parentheses) is its one-letter alias',
    '',
    'EVERYDAY',
  ]
  const column = Math.max(0, ...tiers.everyday.map(each => spelled(each.name).length)) + 2
  for (const command of tiers.everyday) lines.push(`  ${spelled(command.name).padEnd(column)}${brief(command.summary, column + 2)}`)
  lines.push('', 'GROUPS  (mao help <group> explains one)', ...wrapNames(tiers.groups.map(spelled), 2), '')
  lines.push('  mao --help --all lists every command; agents and scripts read `mao ops list --json`.')
  return lines.join('\n')
}

const helpFlags = new Set(['--help', '-h'])

export const helpTiers = {
  /**
   * The root help requests this screen owns: `mao --help` / `-h` with nothing else. `--all` asks for the whole tree, a
   * group's help (`threads --help`) and anything else stays with the parser, which has the real command tree.
   */
  request: (args: ReadonlyArray<string>): { readonly kind: 'everyday' } | undefined => {
    if (args.includes('--all')) return undefined
    const words = args.filter(arg => !leadingSettings.has(arg))
    return words.length === 1 && helpFlags.has(words[0] ?? '') ? { kind: 'everyday' } : undefined
  },
  /**
   * The group words the command table declares that no command answers to: a plugin that is off contributes none of its
   * commands, so its group is a summary with nothing behind it (`traces` while the tracing plugin is disabled, `layout`
   * with no operation behind its summary at all).
   */
  unservedGroups: unservedGroupsOf,
  /** The tiered `mao --help`, from the tables the CLI ships plus the generated plan help already loaded. */
  render: (options: {
    readonly generated: Generated
    readonly entries?: ReadonlyArray<CommandEntry>
    readonly groups?: Readonly<Record<string, string>>
    readonly everydayGroups?: ReadonlyArray<string>
    /** The table this invocation reads, so a letter `cli.shortcuts` repointed prints where it now applies. */
    readonly aliases?: AliasTable | undefined
  }): string =>
    renderEveryday(
      tiersOf({
        entries: options.entries ?? commandTable,
        groups: options.groups ?? commandGroups,
        everydayGroups: options.everydayGroups ?? everydayGroups,
        generated: options.generated,
        aliases: options.aliases,
      }),
    ),
}
