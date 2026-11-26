import type { Command } from './collect.ts'

/** One page as this check reads it: its route (for the message), the file it renders from, and its markdown. */
interface CheckedPage {
  readonly route: string
  readonly source: string
  readonly markdown: string
}

/** A `mao …` mention in a page: the text as written, and the line it sits on. */
interface Mention {
  readonly text: string
  readonly line: number
}

/**
 * The pages a person is onboarded through: the Overview, Start and the Guides. A package, plugin or app README is developer
 * documentation, and a generated catalog page carries plugin descriptions and terminal recordings, so both use shorthand
 * (`mao plugins …`, `mao page`, the REPL's `mao ›` prompt) that is not a command.
 */
const checked = (route: string) => route === '' || route.startsWith('start/') || route.startsWith('guides/')

/**
 * Pages whose `mao` lines name commands the registry does not publish: the plugin-author guide runs the `hello` plugin
 * it writes on the same page, so its `mao hello …` lines are the reader's plugin, not a built-in command.
 */
const installedByThePage = new Set(['docs/guide/plugin-author.md'])

/** A fence whose lines are commands: a recording (`ansi`, `text`) shows output and is not run by anyone. */
const shellFence = (info: string) => /^(?:sh|bash|shell|console|zsh)?$/u.test(info.trim())

/** Every `mao …` mention: the inline code spans of the prose, and each command line of a shell block. */
const mentions = (markdown: string): ReadonlyArray<Mention> => {
  const found: Array<Mention> = []
  let fenced: string | undefined
  for (const [index, line] of markdown.split('\n').entries()) {
    const fence = /^\s*(?:```|~~~)(.*)$/u.exec(line)
    if (fence !== null) {
      fenced = fenced === undefined ? (fence[1] ?? '') : undefined
      continue
    }
    if (fenced !== undefined) {
      if (!shellFence(fenced)) continue
      const command = line.replace(/^\s*\$\s+/u, '').trim()
      if (/^mao(?:\s|$)/u.test(command)) found.push({ text: command, line: index + 1 })
      continue
    }
    for (const match of line.matchAll(/`(mao(?:\s[^`\n]*)?)`/gu)) found.push({ text: match[1] ?? '', line: index + 1 })
  }
  return found
}

/** The words after `mao`, or none for a placeholder (`mao <group> <command>`) or a flag (`mao -p "<prompt>"`). */
const wordsOf = (text: string): ReadonlyArray<string> =>
  text
    .replace(/^mao\s*/u, '')
    .trim()
    .split(/\s+/u)
    .filter(Boolean)

/** `mao <a> <b>`: what the message names. */
const named = (words: ReadonlyArray<string>) => `mao ${words.slice(0, 2).join(' ')}`

/**
 * Every `mao …` mention on the pages a person is onboarded through must name a command the registry publishes: the same
 * command table `docs/reference/commands.md` is built from, generated commands included. A page that tells someone to run
 * a command nobody has is a dead end, and this is what makes it fail before it ships.
 */
const validate = (options: { readonly pages: ReadonlyArray<CheckedPage>; readonly commands: ReadonlyArray<Command> }): ReadonlyArray<string> => {
  const paths = new Set(options.commands.map(command => command.path))
  const longest = Math.max(1, ...[...paths].map(path => path.split(' ').length))
  const problems: Array<string> = []
  for (const page of options.pages) {
    if (!checked(page.route) || installedByThePage.has(page.source)) continue
    for (const mention of mentions(page.markdown)) {
      const words = wordsOf(mention.text)
      const first = words[0]
      if (first === undefined || first.startsWith('-') || first.startsWith('<') || first.startsWith('…')) continue
      let known = false
      for (let length = Math.min(longest, words.length); length > 0; length--)
        if (paths.has(words.slice(0, length).join(' '))) {
          known = true
          break
        }
      if (!known) problems.push(`/${page.route} (line ${mention.line}) mentions ${named(words)}, which is not a command (fix the page or the command)`)
    }
  }
  return problems
}

export const CommandMentions = { validate }
