import type { Kernel } from '@notrecode/kernel/kernel-service'
import type { Runtime, Secrets } from '@notrecode/runtime'
import { Deferred, Effect, Exit, Fiber, Ref } from 'effect'
import { commandGroups, commandTable } from '../command-table.ts'
import { contributedEntries, contributedRoots } from '../contributed-index.ts'
import type { CliFailure } from '../errors.ts'
import { helpTiers } from '../help-tiers.ts'
import type { SharedRuntimeShape } from '../shared-runtime.ts'
import { type Generated, generatedCommands } from './commands.ts'
import type { ExposedOperation, ManifestInspection } from './manifest.ts'

const handWrittenPaths = new Set([...commandTable.map(entry => entry.path), ...Object.keys(commandGroups), 'op'])
/**
 * Only roots with a command of their own. A description-only `commandGroups` key (`models`, `agents`) is an exposed group:
 * counting it as hand-written made its bare form an unknown command instead of loading the generated table.
 */
const handWrittenRoots = new Set([...commandTable.map(entry => entry.path.split(' ')[0] ?? ''), 'op'])
/**
 * The command paths that answer without the generated table: the hand-written rows and the rows a plugin's manifest
 * declares (`contributedIndex`), both data this process holds before any boot. A group is not one: `notre threads
 * --help` lists the generated verbs below `threads`, `drop` is both a command and a group, and so is a declared path with
 * a declared child (`inbox` and `inbox read`), whose help lists the generated `inbox list` beside it.
 */
const declaredPaths = new Set([...commandTable.map(entry => entry.path), 'op', ...contributedEntries.map(entry => entry.path)])
/** `a`, `a b` for `a b c`: the paths a declared command sits below. */
const parentsOf = (path: string) => {
  const words = path.split(' ')
  return words.slice(1).map((_, end) => words.slice(0, end + 1).join(' '))
}
const declaredParents = new Set([...declaredPaths].flatMap(parentsOf))
const declaredLeaf = (words: ReadonlyArray<string>) => {
  const path = words.join(' ')
  return declaredPaths.has(path) && commandGroups[path] === undefined && !declaredParents.has(path)
}
/** The boolean global settings an argv may start with before its command words. */
export const leadingSettings: ReadonlySet<string> = new Set(['--json', '--quiet', '-q', '--no-color'])

/** The command words: after the leading settings, up to the first flag. */
const commandWords = (args: ReadonlyArray<string>) => {
  const start = args.findIndex(arg => !leadingSettings.has(arg))
  const rest = start === -1 ? [] : args.slice(start)
  const end = rest.findIndex(arg => arg.startsWith('-'))
  return { words: end === -1 ? rest : rest.slice(0, end), flagged: end !== -1 }
}

/** Hand-written commands whose positionals are arguments: nothing generated is ever placed below them. */
const verblessRoots = new Set(commandTable.flatMap(entry => (entry.verbless === true ? [entry.path] : [])))

/**
 * A path the hand-written tree does not know may be a generated command; a prompt (it has spaces) never is, and neither is
 * the argument of a verbless command (`completions zsh`).
 */
const unknownPath = ([first, second]: ReadonlyArray<string>) => {
  if (first === undefined || /\s/u.test(first)) return false
  if (!handWrittenRoots.has(first)) return true
  if (verblessRoots.has(first)) return false
  return second !== undefined && !handWrittenPaths.has(`${first} ${second}`)
}

/**
 * Whether this invocation needs the generated table to be current: completing a command name lists it, and a path the
 * hand-written tree does not know may be a generated command. `--help` reads the cached table instead (`cachedForHelp`):
 * help never boots a runtime, so it never writes the installation home. A hand-written command (or completing its
 * arguments), `-p` and a prompt never reach a generated command, so they never pay for a boot (and, except completion,
 * never read the manifest).
 */
export const needsCurrent = (args: ReadonlyArray<string>) => {
  if (args[0] === '__complete') {
    const words = args[1] === '--' ? args.slice(2) : args.slice(1)
    const word = words[0]
    if (word !== undefined && word !== '' && contributedRoots.some(root => (words.length === 1 ? root.startsWith(word) : root === word))) return false
    const before = commandWords(words.slice(0, -1))
    return (!before.flagged && before.words.length <= 1) || unknownPath(before.words)
  }
  // Help always reads the cached table (`generatedFor`), stale or not: it never needs a boot.
  if (helpRequested(args)) return false
  return unknownPath(commandWords(args).words)
}

/** `--help` (and `-h`) lists the generated commands from the cached manifest, stale or not: help writes nothing. */
const helpRequested = (args: ReadonlyArray<string>) => args.includes('--help') || args.includes('-h')

/**
 * Whether a `--help` has to read the table: the root's help lists the groups a generated command opens, `--all` lists
 * every path below them, a hand-written group's help lists the generated verbs under it (`notre threads --help`), and a
 * command only the table knows has only the table to document it. A declared leaf command's own help is the parser's
 * document: `notre status --help` read the manifest, and planned all 271 operations from the snapshot, for nothing.
 */
const helpNeedsGenerated = (args: ReadonlyArray<string>) => {
  if (args.includes('--all')) return true
  const { words } = commandWords(args)
  return words.length === 0 || !declaredLeaf(words)
}

/** The runtime a boot left open, with the operations it wrote: both belong to the command that needed the boot. */
interface Booted {
  readonly shared: SharedRuntimeShape
  readonly operations: ReadonlyArray<ExposedOperation>
}

/**
 * The generated commands for this invocation, from the per-project manifest. When it must be current and is stale (or
 * missing), the full runtime boots once to rebuild it (`tools.list`), then the command runs as usual. `placed` asks for
 * the flagless plan the root help reads (`helpTiers`): paths, aliases and summaries, no input schema compiled.
 */
const load = (options: {
  readonly current: boolean
  readonly group?: string | undefined
  readonly inspected?: ManifestInspection | undefined
  readonly placed?: boolean | undefined
}) =>
  Effect.gen(function* () {
    const { exposedManifest } = yield* Effect.promise(() => import('./manifest.ts'))
    const { exposedPlan } = yield* Effect.promise(() => import('./plan.ts'))
    const booted = yield* Ref.make<Booted | undefined>(undefined)
    const operations = yield* exposedManifest.load({
      mode: options.current ? 'fresh' : 'cached',
      inspected: options.inspected,
      /**
       * One boot for both jobs: the runtime that rewrites a stale manifest stays open and serves the command that needed
       * the rewrite (two boots of the full profile were 2 643 ms + 11 ms of `plugin resolution` from sources). It answers
       * as `SharedRuntime`, so the command's own `withCliRuntime`/`withCoreRuntime` reuse this kernel instead of booting a
       * second one, and this invocation's scope — opened by `runCli` around the command — closes it.
       */
      boot: refresh =>
        Effect.gen(function* () {
          const { withCliRuntime } = yield* Effect.promise(() => import('../runtime.ts'))
          const ready = yield* Deferred.make<Booted, CliFailure>()
          const fiber = yield* Effect.forkScoped(
            withCliRuntime(({ kernel, runtime, project }) =>
              Effect.gen(function* () {
                const written = yield* refresh(kernel)
                const context = yield* Effect.context<Kernel | Runtime | Secrets>()
                yield* Deferred.succeed(ready, { shared: { services: { kernel, runtime, project }, context }, operations: written })
                // The runtime outlives the boot: it runs the command, and the command's scope closes it.
                return yield* Effect.never
              }),
            ),
          )
          // A boot that fails before it is ready fails here: awaiting a runtime that never arrives would hang the command.
          const shared = yield* Effect.raceFirst(
            Deferred.await(ready),
            Effect.flatMap(Fiber.await(fiber), exit => (Exit.isFailure(exit) ? Effect.failCause(exit.cause) : Effect.never)),
          )
          yield* Ref.set(booted, shared)

          return shared.operations
        }),
    })
    const runtime = (yield* Ref.get(booted))?.shared

    if (options.placed === true) return { commands: exposedPlan.placed({ operations }), runtime } satisfies Generated
    const grouped = options.group === undefined ? [] : exposedPlan.commands({ operations, group: options.group })
    return { commands: grouped.length > 0 ? grouped : exposedPlan.commands({ operations }), runtime } satisfies Generated
  })

/**
 * The first command word, the only group `runCli` builds when generated commands live under it (`op` is `ops`). With
 * none there, the word may be a prompt, whose help lists every command: then the whole table is planned.
 */
const groupOf = (args: ReadonlyArray<string>) => {
  const word = args.find(arg => !leadingSettings.has(arg))
  if (word === undefined || word.startsWith('-') || /\s/u.test(word)) return undefined
  return word === 'op' ? 'ops' : word
}

/**
 * For one argv (`runCli`); `current` for a caller that lists every command (`notre guide commands`, the REPL's `/help`).
 * An argv that needs no current table never reaches a generated command (`needsCurrent`), so it reads no manifest at all;
 * only completing an argument does, for the id lists of generated commands. `--help` reads the cached manifest without
 * refreshing it, and only where the table is what gets documented (`helpNeedsGenerated`): a help call boots no runtime
 * and writes nothing (not even a missing manifest).
 */
export const generatedFor = {
  args: (args: ReadonlyArray<string>, inspected?: ManifestInspection) => {
    const current = needsCurrent(args)
    const group = groupOf(args)
    if (args[0] === '__complete') return load({ current, group: current ? group : undefined, inspected })
    if (current || (helpRequested(args) && helpNeedsGenerated(args)))
      // The root help is the only screen that reads the table without printing a flag: `--all` and a group's help are
      // the parser's own document (`makeCli`), which needs every field.
      return load({ current, group, inspected, placed: helpTiers.request(args)?.kind === 'everyday' })
    return Effect.succeed(generatedCommands.none)
  },
  // Its callers (the REPL, `__complete`) close the boot at once: they read the table, not the runtime it opened.
  current: Effect.scoped(load({ current: true })),
}
