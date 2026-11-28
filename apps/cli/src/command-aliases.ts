import { Schema } from 'effect'
import { type CommandEntry, commandGroupAlias, commandGroups, commandTable } from './command-table.ts'
import type { Generated } from './exposed/commands.ts'

/**
 * Short aliases: the one-letter spellings of command words, jj-style (`mao t l` for `mao threads list`).
 *
 * Every alias is declared data, never guessed at parse time: a hand-written command declares its own in the command
 * table (`CommandEntry.alias`), a group declares its own beside its summary (`commandGroupAliases`), and a plugin
 * declares its own on its manifest row (`PluginCliCommand.alias`), while a generated command's verb takes its first
 * letter from the operation's group (`exposed/plan.ts` derives it, only where that letter is unique among the group's
 * verbs). This module builds the one table those declarations add up to, and refuses a contradictory one loudly
 * (`CommandAliasConflict`): adding a sibling can never silently change or repoint an existing alias.
 */

/** One alias: the word it abbreviates (`threads`, `threads list`), and the single letter that spells it. */
export interface CommandAlias {
  readonly path: string
  readonly alias: string
}

/** A letter that abbreviates two words at one level, or that spells a sibling's own name: the table contradicts itself. */
class CommandAliasConflict extends Schema.TaggedError<CommandAliasConflict>()('CommandAliasConflict', {
  path: Schema.String,
  alias: Schema.String,
  /** The other path (or word) that claims the same letter. */
  other: Schema.String,
  /** What is wrong, in the words of the fix. */
  reason: Schema.String,
  message: Schema.String,
}) {}

/** An alias is one lower-case letter: a jj-style shorthand, not a second name. */
const isLetter = (alias: string) => /^[a-z]$/u.test(alias)

/** One level of the tree: the words a person can type there, and the letter a few of them also answer to. */
interface Level {
  readonly words: Set<string>
  /** Word → its alias, both spellings for the same command. */
  readonly aliases: Map<string, string>
}

/** The table every reader shares: help, completion, `mao guide commands` and argv expansion. */
export interface AliasTable {
  /** Every alias the build accepted, sorted by path: what help, completion and the docs list. */
  readonly declared: ReadonlyArray<CommandAlias>
  /** The letter a canonical path answers to (`threads` → `t`), when it has one. */
  readonly of: (path: string) => string | undefined
  /** The canonical words directly under `prefix`, each with the letter it also answers to. */
  readonly children: (prefix: string) => ReadonlyArray<{ readonly word: string; readonly alias: string | undefined }>
  /**
   * `mao threads list` → `t l`: every word an alias spells out, for one command's `--help`. Absent when a level of it
   * has no alias.
   */
  readonly shorthand: (path: string) => string | undefined
  /**
   * The typed words with every alias spelled out as the command it stands for (`t l` → `threads list`). A word that is
   * no command word at its position ends the walk: the rest is that command's own arguments.
   */
  readonly expand: (words: ReadonlyArray<string>) => ReadonlyArray<string>
}

/** The last word of a path: `threads list` → `list`. */
const lastWord = (path: string) => path.slice(path.lastIndexOf(' ') + 1)

/** The path without its last word: `threads list` → `threads`, `threads` → ''. */
const parentOf = (path: string) => (path.includes(' ') ? path.slice(0, path.lastIndexOf(' ')) : '')

const conflict = (options: { readonly path: string; readonly alias: string; readonly other: string; readonly reason: string; readonly message: string }) =>
  new CommandAliasConflict({ ...options })

/**
 * The table one set of declarations builds. Throws `CommandAliasConflict` for a letter that is not one letter, for two
 * words at one level claiming the same letter, and for a letter that spells a sibling's own name — so a collision fails
 * the CLI's own tests instead of quietly changing what `mao t` means.
 */
export const aliasTableOf = (options: {
  /** Every command word: hand-written entries, groups, and the generated commands of this invocation. */
  readonly paths: ReadonlyArray<ReadonlyArray<string>>
  readonly declared: ReadonlyArray<CommandAlias>
  /** Letters a generated command's verb took from its operation's group (`GeneratedCommand.alias`). */
  readonly derived: ReadonlyArray<CommandAlias>
}): AliasTable => {
  const levels = new Map<string, Level>()
  const level = (prefix: string) => {
    const found = levels.get(prefix)
    if (found !== undefined) return found
    const made = { words: new Set<string>(), aliases: new Map<string, string>() }
    levels.set(prefix, made)
    return made
  }
  for (const path of options.paths) for (let index = 0; index < path.length; index += 1) level(path.slice(0, index).join(' ')).words.add(path[index] ?? '')

  const claimed = new Map<string, string>()
  const accept = (candidate: CommandAlias) => {
    if (!isLetter(candidate.alias))
      throw conflict({
        path: candidate.path,
        alias: candidate.alias,
        other: candidate.alias,
        reason: 'an alias is one lower-case letter',
        message: `the alias "${candidate.alias}" of mao ${candidate.path} is not one lower-case letter`,
      })
    const prefix = parentOf(candidate.path)
    const word = lastWord(candidate.path)
    const here = level(prefix)
    const spelled = `${prefix} ${candidate.alias}`.trim()
    const already = here.aliases.get(word)
    if (already !== undefined && already !== candidate.alias)
      throw conflict({
        path: candidate.path,
        alias: candidate.alias,
        other: already,
        reason: `already answers to "${already}"`,
        message: `mao ${candidate.path} is declared as both "${already}" and "${candidate.alias}"`,
      })
    for (const [other, alias] of here.aliases)
      if (alias === candidate.alias && other !== word)
        throw conflict({
          path: candidate.path,
          alias: candidate.alias,
          other: `${prefix} ${other}`.trim(),
          reason: 'claims the same letter as another command at that level',
          message: `mao ${candidate.alias} would mean both mao ${candidate.path} and mao ${`${prefix} ${other}`.trim()}`,
        })
    if (here.words.has(candidate.alias) && candidate.alias !== word)
      throw conflict({
        path: candidate.path,
        alias: candidate.alias,
        other: `${prefix} ${candidate.alias}`.trim(),
        reason: 'is the name of a command at that level',
        message: `mao ${candidate.alias} is mao ${spelled}, a command of its own, and cannot also abbreviate mao ${candidate.path}`,
      })
    here.aliases.set(word, candidate.alias)
    claimed.set(candidate.path, candidate.alias)
  }
  for (const candidate of options.declared) accept(candidate)
  for (const candidate of options.derived) accept(candidate)

  const childrenAt = (prefix: string) => {
    const here = levels.get(prefix)
    if (here === undefined) return []
    return [...here.words].sort().map(word => ({ word, alias: here.aliases.get(word) }))
  }
  /** The word `typed` names at `prefix`: itself when it is a command word there, else the word it abbreviates. */
  const canonicalAt = (prefix: string, typed: string) => {
    const here = levels.get(prefix)
    if (here === undefined) return undefined
    if (here.words.has(typed)) return typed
    for (const [word, alias] of here.aliases) if (alias === typed) return word
    return undefined
  }
  return {
    declared: [...options.declared].sort((left, right) => left.path.localeCompare(right.path)),
    of: path => claimed.get(path),
    children: childrenAt,
    // A path with no alias at one of its levels has no shorthand: `mao t remote list` is not a spelling anyone reads.
    shorthand: path => {
      const words = path.split(' ')
      const alias = words.map((_, index) => claimed.get(words.slice(0, index + 1).join(' ')))
      return alias.every(each => each !== undefined) ? alias.join(' ') : undefined
    },
    expand: words => {
      const expanded = [...words]
      for (let index = 0; index < expanded.length; index += 1) {
        const canonical = canonicalAt(expanded.slice(0, index).join(' '), expanded[index] ?? '')
        if (canonical === undefined) break
        expanded[index] = canonical
      }
      return expanded
    },
  }
}

/** The aliases declared beside hand-written commands and groups (a plugin's rows arrive with `commandTable`). */
const declaredAliases = (options: {
  readonly entries?: ReadonlyArray<CommandEntry>
  /** The group letters to use instead of the command table's own, for a test that pins a small table. */
  readonly groupAliases?: ReadonlyArray<readonly [string, string]>
}): ReadonlyArray<CommandAlias> => [
  ...(options.entries ?? commandTable).filter(entry => entry.alias !== undefined).map(entry => ({ path: entry.path, alias: entry.alias ?? '' })),
  // A group declares its letter beside its summary; a group without one contributes nothing.
  ...Object.keys(commandGroups).flatMap(path => {
    const alias = options.groupAliases?.find(([group]) => group === path)?.[1] ?? commandGroupAlias(path)
    return alias === undefined ? [] : [{ path, alias }]
  }),
]

/** Every command word of the declared table, without any generated command: enough to spell `t l` as `threads list`. */
const declaredPaths: ReadonlyArray<ReadonlyArray<string>> = [
  ...commandTable.filter(entry => entry.path !== '').map(entry => entry.path.split(' ')),
  ...Object.keys(commandGroups).map(path => path.split(' ')),
]

/**
 * The table one invocation reads, and the one its tests check: the declared aliases plus the letters the placed generated
 * verbs derived (`exposedPlan.aliases`). Every word the invocation can reach is a level of it, so expansion, completion
 * and help all read the same spellings.
 */
const build = (options: {
  readonly derived: ReadonlyArray<CommandAlias>
  /** The generated paths that can be reached here, when the caller has them; the declared words are always included. */
  readonly paths?: ReadonlyArray<ReadonlyArray<string>>
  /** The declared aliases to use instead of the module's own, for a test that pins a small table. */
  readonly declared?: ReadonlyArray<CommandAlias>
}): AliasTable =>
  aliasTableOf({
    paths: [...declaredPaths, ...(options.paths ?? [])],
    declared: options.declared ?? declaredAliases({}),
    derived: options.derived,
  })

/** The table of one `mao` invocation: the declared words, the verbs the generated plan placed, every alias of both. */
const table = (options: { readonly generated: Generated }): AliasTable =>
  build({
    derived: options.generated.commands.flatMap(command => (command.alias === undefined ? [] : [{ path: command.path.join(' '), alias: command.alias }])),
    paths: options.generated.commands.flatMap(command => [command.path, ...command.aliases]),
  })

/**
 * What the CLI knows before any manifest is read: the hand-written commands, the plugin rows generated into it, and
 * every group. `mao t l` expands here first, so the words the pre-boot guard, the manifest's group choice, the help and
 * the parser see are already canonical; a generated verb's own letter (`threads list`'s `l`) arrives with the cached
 * manifest, and an alias never costs a boot.
 */
const declaredOnly = build({ derived: [] })

/** The aliases this build declares, validated once at import: a contradiction fails the CLI's tests, not a person's run. */
const declared = declaredOnly.declared

export const commandAliases = { declared, declaredOnly, build, table }
