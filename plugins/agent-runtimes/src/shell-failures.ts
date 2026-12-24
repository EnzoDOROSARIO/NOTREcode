import type { Schema } from 'effect'

/** One way a shell command goes wrong whatever the task was: the friction ledger counts these. */
interface ShellFailureClass {
  readonly id: string
  /** The fixed words the ledger keeps. A command and its output can hold secrets, so neither is ever recorded. */
  readonly label: string
  readonly pattern: RegExp
  /** Counted even when the CLI reports success: a later command of the same line hides the shell's own failure. */
  readonly evenWhenNotFlagged?: true
}

/** The first class that matches names the failure. Each pattern starts at a line start, where the shell or tool writes it. */
const classes: ReadonlyArray<ShellFailureClass> = [
  {
    id: 'no-matches-found',
    label: 'zsh stopped a command because a glob matched no file',
    pattern: /^(?:\(eval\)|zsh)(?::\d+)?: no matches found: /mu,
    evenWhenNotFlagged: true,
  },
  {
    id: 'command-not-found',
    label: 'a command is not installed or not on PATH',
    pattern: /^\S*(?:sh|\(eval\))(?::(?: line)? ?\d+)?: (?:\S+: )?command not found/mu,
  },
  { id: 'no-such-column', label: 'a SQL query names a column its table does not have', pattern: /^.{0,80}\bno such column: /mu },
  { id: 'unknown-option', label: 'a command was given an option it does not have', pattern: /^\S+: (?:illegal|invalid|unrecognized|unknown) option\b/mu },
  { id: 'parse-error', label: 'the shell could not parse the command', pattern: /^(?:\(eval\)|zsh)(?::\d+)?: (?:parse error|unmatched )/mu },
  { id: 'no-such-file', label: 'a command names a file or folder that does not exist', pattern: /^\S+: .{0,400}\bno such file or directory/imu },
]

/** The names the CLIs give the tool that runs a shell command. */
const shellTools: ReadonlySet<string> = new Set(['Bash', 'bash', 'shell'])

/** Only this much of an output is read: a shell writes its own failure early, and a turn must not scan megabytes. */
const readChars = 20_000

/** The text of a tool result: plain, Claude's content blocks, or the object Codex answers with. */
const textOf = (output: Schema.Json): string => {
  if (typeof output === 'string') return output.slice(0, readChars)
  if (Array.isArray(output)) return output.map(textOf).join('\n').slice(0, readChars)
  if (output === null || typeof output !== 'object') return ''
  const text = 'text' in output ? output.text : 'output' in output ? output.output : undefined
  return typeof text === 'string' ? text.slice(0, readChars) : ''
}

/** Names the kind of failure a turn's shell calls end in, from the results alone. One per turn: it holds the open calls. */
export class ShellFailures {
  readonly #calls = new Set<string>()

  noteCall(callId: string, tool: string): void {
    if (shellTools.has(tool)) this.#calls.add(callId)
  }

  /** What the ledger records for this result, or `undefined` when it is not a shell call or its failure has no class. */
  failureOf(callId: string, output: Schema.Json, isError: boolean): { readonly key: string; readonly label: string } | undefined {
    if (!this.#calls.delete(callId)) return undefined
    const text = textOf(output)
    const found = classes.find(each => (isError || each.evenWhenNotFlagged === true) && each.pattern.test(text))
    return found === undefined ? undefined : { key: `failure:shell:${found.id}`, label: found.label }
  }
}
