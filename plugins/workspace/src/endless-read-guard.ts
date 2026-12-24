import { contribute, Verdict } from '@notrecode/kernel/contribution'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { shellGuard, shellRun } from '@notrecode/tools-core/contracts'
import { Effect } from 'effect'
import { shellSegmentsOf } from './shell-segments.ts'

/**
 * `read -t 8 < /dev/zero` was how agents waited once `sleep` was refused. The device is always readable and never sends
 * a newline, so in zsh the timeout never applies: the shell keeps a core busy while its buffer doubles, and crashes at
 * 1 GiB after three to four minutes (five crashes inside `read` on 2026-12-24, three matched to this command). Each crash report can make macOS rebuild its 1.35 GB
 * symbol cache. The command is refused before it spawns, with the waits that end.
 */

const leading = new Set(['do', 'then', 'else', 'elif', 'if', 'while', 'until', '!', '{', 'command', 'builtin', 'time'])
const assignment = /^[A-Za-z_][A-Za-z0-9_]*=/u
/** `read -k 1`, `-n 1` and `-N 1` stop after a number of characters, so they end on this device too. */
const countedRead = /^-[A-Za-z]*[knN]/u

const readsZeroDevice = (words: ReadonlyArray<string>) =>
  words.some((word, index) => /^0?<\/dev\/zero\)*$/u.test(word) || (/^0?<$/u.test(word) && /^\/dev\/zero\)*$/u.test(words[index + 1] ?? '')))

/** The first segment that reads a line from `/dev/zero`, or `undefined` when none does. */
export const endlessReadOf = (command: string): string | undefined => {
  for (const { segment, words } of shellSegmentsOf(command)) {
    const start = words.findIndex(word => !leading.has(word) && !assignment.test(word))
    if (start < 0 || words[start] !== 'read') continue
    const rest = words.slice(start + 1)
    if (readsZeroDevice(rest) && !rest.some(word => countedRead.test(word))) return segment.slice(0, 120)
  }
  return undefined
}

const refusal = (segment: string): string =>
  `\`${segment}\` never times out: /dev/zero never sends a line, so the shell fills its memory and crashes. Wait for a fleet run with \`node --run test:remote -- wait <id> <seconds>\`, start other long commands in the background, or end the turn with a wake.`

const verdictOf = (command: string) => {
  const segment = endlessReadOf(command)
  return Effect.succeed(segment === undefined ? Verdict.allow : Verdict.deny(refusal(segment)))
}

/** On `shell.run` and on `shell.guard`, the hook a launched Claude Code or Codex session runs before its own shell tool. */
export const endlessReadGuardContributions = [
  whenLoaded(contribute(shellRun).admit({ name: 'endless-read-guard', guard: input => verdictOf(input.command) })),
  whenLoaded(
    contribute(shellGuard).admit({
      name: 'endless-read-guard',
      guard: input => (input._tag === 'Claim' ? verdictOf(input.command) : Effect.succeed(Verdict.allow)),
    }),
  ),
]
