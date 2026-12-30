import type { Schema } from 'effect'
import { makePageChannel } from './shell-channel.ts'

/**
 * The presses under way on the page: a press's identity is the command id without its `page.` prefix and the command's
 * own input, so pressing the same command with the same input again while one is unanswered is that same press. A
 * press is published until its panel is answered or refused.
 */
const samePresses = (left: ReadonlySet<string>, right: ReadonlySet<string>): boolean => left.size === right.size && [...left].every(press => right.has(press))

const channel = makePageChannel<ReadonlySet<string>>(new Set(), samePresses)

export const commandPresses = {
  /** The identity of pressing `command` with `input`: the command id without `page.` and the command's own input. */
  of: (command: string, input: Schema.Json): string => JSON.stringify([command.replace(/^page\./u, ''), input]),
  /** Publishes the presses under way; a set equal to the current one tells nobody. */
  publish: (presses: ReadonlySet<string>): void => channel.publish(new Set(presses)),
  /** The presses under way right now. */
  current: (): ReadonlySet<string> => channel.current(),
  /** The presses under way on subscribe, then each distinct set. */
  changes: channel.changes,
}
