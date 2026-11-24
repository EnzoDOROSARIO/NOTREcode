import { agentsList } from '@maocode/agent-loop/contracts'
import { runsList } from '@maocode/runs'
import { threadsList } from '@maocode/threads/contracts'
import { type Command, CommandSpec } from 'effect/cli'
import { Effect, Option } from 'effect'
import { type ArgumentCompletion, commandEntry } from '../command-table.ts'
import { cliErrors } from '../errors.ts'
import { Output } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'
import { chapterNames } from './guide.ts'
import { ops } from './ops.ts'

/** Thread and run ids need storage, so only these completions boot the core profile; everything else is static or registry-only. */
const threadIds = withCliRuntime(({ kernel }) => kernel.invoke(threadsList, { limit: 50 }).pipe(Effect.map(page => page.threads.map(thread => thread.id))), {
  capabilities: [],
  pluginLoad: 'off',
})

const runIds = withCliRuntime(({ kernel }) => kernel.invoke(runsList, { limit: 50 }).pipe(Effect.map(runs => runs.map(run => run.runId))), {
  capabilities: [],
  pluginLoad: 'off',
})

/** Agent ids come from the agent-loop settings; only `mao __complete agents show` boots that one capability. */
const agentIds = withCliRuntime(({ kernel }) => kernel.invoke(agentsList, {}).pipe(Effect.map(agents => agents.map(agent => agent.id))), {
  capabilities: ['agent-loop'],
  pluginLoad: 'off',
})

const argumentCandidates = (completion: ArgumentCompletion) => {
  switch (completion) {
    case 'operation':
      return ops.operationIds
    case 'thread':
      return threadIds
    case 'run':
      return runIds
    case 'agent':
      return agentIds
    case 'shell':
      return Effect.succeed(['bash', 'zsh', 'fish'])
    case 'chapter':
      return Effect.succeed(chapterNames)
    case 'group':
      return Effect.succeed([])
  }
}

/** Flags whose value is an id get live candidates; choice flags list their literals. */
const flagValueCandidates = (flag: CommandSpec.Flag) => {
  if (flag.type._tag === 'Choice') return Effect.succeed([...flag.type.values])
  if (flag.name === 'resume') return threadIds
  return Effect.succeed<ReadonlyArray<string>>([])
}

const flagNames = (flag: CommandSpec.Flag) => [`--${flag.name}`, ...flag.aliases.map(alias => (alias.length === 1 ? `-${alias}` : `--${alias}`))]

const findFlag = (spec: CommandSpec.Spec, token: string): CommandSpec.Flag | undefined =>
  spec.flags.find(flag => !flag.hidden && flagNames(flag).includes(token.split('=')[0] ?? token))

/**
 * Candidates for the last word, given the words before it. Walks the command tree with the same spec effect/cli parses
 * with, so completion and parsing cannot disagree; positional candidates come from the command table.
 */
const candidates = (options: { readonly command: Command.Command.Any; readonly words: ReadonlyArray<string> }) =>
  Effect.gen(function* () {
    const words = options.words.length === 0 ? [''] : options.words
    const current = words[words.length - 1] ?? ''
    const before = words.slice(0, -1)
    const root = options.command
    const specAt = (path: ReadonlyArray<string>) => CommandSpec.resolve(root, path)
    let path: Array<string> = [root.name]
    let positional = 0
    let pendingFlag: CommandSpec.Flag | undefined
    for (const word of before) {
      const spec = Option.getOrUndefined(specAt(path))
      if (spec === undefined) break
      if (pendingFlag !== undefined) {
        pendingFlag = undefined
        continue
      }
      if (word.startsWith('-')) {
        const flag = findFlag(spec, word)
        if (flag !== undefined && flag.type._tag !== 'Boolean' && !word.includes('=')) pendingFlag = flag
        continue
      }
      const sub = positional === 0 ? spec.subcommands.find(candidate => candidate.name === word || candidate.alias === word) : undefined
      if (sub !== undefined) {
        path = [...path, sub.name]
        continue
      }
      positional += 1
    }
    const spec = Option.getOrUndefined(specAt(path))
    if (spec === undefined) return []
    const matching = (values: ReadonlyArray<string>) => values.filter(value => value.startsWith(current))
    if (pendingFlag !== undefined) return matching(yield* flagValueCandidates(pendingFlag))
    if (current.startsWith('-')) return matching(spec.flags.filter(flag => !flag.hidden).flatMap(flagNames))
    if (positional === 0 && spec.subcommands.length > 0) {
      const subcommands = spec.subcommands.filter(sub => !sub.unlisted).map(sub => sub.name)
      const entry = commandEntry(path.slice(1).join(' '))
      const extra = entry?.complete === undefined || path.length === 1 ? [] : yield* argumentCandidates(entry.complete)
      return matching([...subcommands, ...extra])
    }
    const entry = commandEntry(path.slice(1).join(' '))
    if (entry?.complete === undefined || positional > 0) return []
    return matching(yield* argumentCandidates(entry.complete))
  }).pipe(Effect.mapError(cliErrors.renderError))

const printCandidates = (options: { readonly command: Command.Command.Any; readonly words: ReadonlyArray<string> }) =>
  Effect.gen(function* () {
    const out = yield* Output
    // A completion must never print an error into the user's prompt line: no candidates instead.
    const found = yield* candidates(options).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
    for (const candidate of found) yield* out.line(candidate)
  })

/** The candidates `mao __complete` prints (the scripts that call it are in `completion-scripts.ts`). */
export const completions = { printCandidates }
