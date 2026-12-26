import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Host, layerNode } from '@notrecode/host'
import { Config, Console, Effect, FileSystem, Layer, Path, Runtime, Schema, Stdio } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { mistypedCommand } from '../../apps/cli/src/obvious-command.ts'
import { Orchestrator } from '../test-remote/orchestrator.ts'
import { allowLocalFrom } from '../test-remote/route.ts'

export const scopes = {
  web: ['apps/web'],
  cli: ['apps/cli'],
  tui: ['apps/tui'],
  core: ['packages'],
  plugins: ['plugins'],
  tooling: ['tooling', 'verification', 'deploy', 'docs', 'poc', 'apps/chat-bridge-worker', 'apps/landing-store-worker'],
} as const satisfies Record<string, ReadonlyArray<string>>

type Scope = keyof typeof scopes
const isScope = (value: string): value is Scope => Object.hasOwn(scopes, value)
export const scopeNames = Object.keys(scopes).filter(isScope)

const fleetCommand = 'node --run test:remote -- unit --changed'

const scopeLines = scopeNames.map(scope => {
  const listed = scopes[scope].map(directory => `${directory}/`).join(', ')
  return `  ${scope.padEnd(8)} ${listed}${scope === 'plugins' ? ', or the named plugin folders (`pnpm test:plugins threads backlog`)' : ''}`
})

const usage = [
  'node tooling/test-scope/main.ts <scope> [names…] [--vitest-flags]',
  '',
  'Runs the unit tests of one part of the repository through `vitest run --project unit`.',
  '',
  'Scopes:',
  ...scopeLines,
  '',
  'Arguments after the scope:',
  '  <name>…  plugin folders under plugins/ for test:plugins only (`plugins/threads` and `plugins/threads/` mean `threads`)',
  '  --…      everything from the first flag on goes to Vitest unchanged, in order (`--maxWorkers 2`, `-t "some name"`);',
  '           put plugin names before the flags (`pnpm test:plugins threads --coverage`); a lone `--` is dropped',
  '',
  '`pnpm test` runs the tests your change needs, and `pnpm test:unit <file>` runs any unit test file.',
].join('\n')

type ScopePlan =
  | { readonly _tag: 'Run'; readonly filters: ReadonlyArray<string>; readonly flags: ReadonlyArray<string> }
  | { readonly _tag: 'Help' }
  | { readonly _tag: 'Usage'; readonly message: string; readonly hint: string }

const folder = (root: string, directory: string) => `${root.replace(/\/+$/u, '')}/${directory}/`

const suggest = (word: string, candidates: ReadonlyArray<string>): string | undefined =>
  mistypedCommand({ words: [word], paths: candidates.map(candidate => [candidate]) })?.suggestion

const pluginName = (name: string) => name.replace(/^plugins\//u, '').replace(/\/+$/u, '')

const withoutFlagWords = (flags: ReadonlyArray<string>, words: ReadonlyArray<string>) => {
  const left = [...words]
  return flags.filter(token => {
    const at = left.indexOf(token)
    if (at === -1) return true
    left.splice(at, 1)
    return false
  })
}

const fleetRefusal = (input: { readonly whole: boolean; readonly fleet: boolean; readonly ci: boolean }) =>
  !input.whole || !input.fleet || input.ci
    ? undefined
    : {
        message: `test-scope: a whole-scope run is refused on this machine: it sends checks to the fleet, and running one here slows every agent thread it hosts. Run it on the fleet: \`${fleetCommand}\`. To run it here anyway, set \`NOTRECODE_TEST_REMOTE_ALLOW_LOCAL=1\`.`,
        hint: 'Name plugin folders for test:plugins (`pnpm test:plugins threads backlog`) to run only those here.',
      }

export const scopePlan = (input: {
  readonly root: string
  readonly args: ReadonlyArray<string>
  readonly plugins: ReadonlyArray<string>
  readonly fleet: boolean
  readonly ci: boolean
  readonly filtersAfterFlags: (flags: ReadonlyArray<string>) => ReadonlyArray<string>
}): ScopePlan => {
  const args = input.args.filter(arg => arg !== '--')
  if (args.length === 1 && args[0] === '--help') return { _tag: 'Help' }
  const [scopeArg, ...rest] = args
  if (scopeArg === undefined) return { _tag: 'Usage', message: 'test-scope: name a scope', hint: `Name one of ${scopeNames.join(', ')}.\n\n${usage}` }
  if (scopeArg.startsWith('-'))
    return { _tag: 'Usage', message: `test-scope: no scope named before \`${scopeArg}\``, hint: `Name one of ${scopeNames.join(', ')}.\n\n${usage}` }
  if (!isScope(scopeArg)) {
    const suggestion = suggest(scopeArg, scopeNames)
    return {
      _tag: 'Usage',
      message: `test-scope: unknown scope \`${scopeArg}\`${suggestion === undefined ? '' : `. Did you mean ${suggestion}?`}`,
      hint: `Name one of ${scopeNames.join(', ')}.\n\n${usage}`,
    }
  }

  const flagAt = rest.findIndex(arg => arg.startsWith('-'))
  const names = flagAt === -1 ? rest : rest.slice(0, flagAt)
  const flags = flagAt === -1 ? [] : rest.slice(flagAt)

  if (scopeArg !== 'plugins' && names.length > 0)
    return {
      _tag: 'Usage',
      message: `test-scope: test:${scopeArg} takes no names (got ${names.join(' ')})`,
      hint: `Run named files with \`pnpm test:unit ${names.join(' ')}\` (\`pnpm test:unit <file>\` runs any unit test file), or \`pnpm test\` for the tests your change needs.`,
    }

  const selected = scopeArg === 'plugins' ? names.map(pluginName) : names
  if (scopeArg === 'plugins' && selected.length > 0) {
    for (const [at, name] of selected.entries()) {
      if (input.plugins.includes(name)) continue
      const suggestion = suggest(name, input.plugins)
      return {
        _tag: 'Usage',
        message: `test-scope: unknown plugin \`${names[at] ?? name}\`${suggestion === undefined ? '' : `. Did you mean ${suggestion}?`}`,
        hint:
          suggestion === undefined
            ? `Name plugin folders under plugins/ (for example \`pnpm test:plugins backlog\`), or pass no name to run every plugin.`
            : `Run \`pnpm test:plugins ${suggestion}\`, or name plugin folders under plugins/ (no name runs every plugin).`,
      }
    }
  }

  let afterFlags: ReadonlyArray<string> = []
  if (flags.length > 0) {
    try {
      afterFlags = input.filtersAfterFlags(flags)
    } catch {
      afterFlags = []
    }
  }
  if (afterFlags.length > 0) {
    const words = afterFlags.join(' ')
    if (scopeArg === 'plugins') {
      const command = ['pnpm test:plugins', ...names, ...afterFlags, ...withoutFlagWords(flags, afterFlags)].join(' ')
      return {
        _tag: 'Usage',
        message: `test-scope: \`${words}\` comes after the flags`,
        hint: `Put plugin names before the flags: \`${command}\`.`,
      }
    }
    return {
      _tag: 'Usage',
      message: `test-scope: \`${words}\` comes after the flags`,
      hint: `test:${scopeArg} takes no names; run named files with \`pnpm test:unit ${words}\` (\`pnpm test:unit <file>\` runs any unit test file), or \`pnpm test\` for the tests your change needs.`,
    }
  }

  const whole = scopeArg !== 'plugins' || selected.length === 0
  const refusal = fleetRefusal({ whole, fleet: input.fleet, ci: input.ci })
  if (refusal !== undefined) return { _tag: 'Usage', ...refusal }

  const directories: ReadonlyArray<string> = scopeArg === 'plugins' && selected.length > 0 ? selected.map(name => `plugins/${name}`) : scopes[scopeArg]
  return { _tag: 'Run', filters: directories.map(directory => folder(input.root, directory)), flags }
}

class UsageError extends Schema.TaggedError<UsageError>()('UsageError', { message: Schema.String, hint: Schema.String }) {
  override readonly [Runtime.errorExitCode] = 2
  override readonly [Runtime.errorReported] = false
}

const pluginFolders = Effect.fn('test-scope plugin folders')(function* (root: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = path.join(root, 'plugins')
  const entries = yield* fs.readDirectory(directory)
  const present = yield* Effect.forEach(
    entries,
    entry => Effect.map(fs.exists(path.join(directory, entry, 'package.json')), exists => (exists ? entry : undefined)),
    { concurrency: 16 },
  )

  return present.filter((entry): entry is string => entry !== undefined).toSorted()
})

const program = Effect.gen(function* () {
  const path = yield* Path.Path
  const root = path.resolve(import.meta.dirname, '../..')
  const args = yield* (yield* Stdio.Stdio).args
  const ci = allowLocalFrom({ env: yield* Config.String('CI').pipe(Config.withDefault('')) })
  const fleet = ci ? false : yield* Orchestrator.typechecksOnFleet(root)
  const words = args.filter(arg => arg !== '--')
  const hasFlags = words.slice(1).some(arg => arg.startsWith('-'))
  const filtersAfterFlags = hasFlags
    ? yield* Effect.promise(async () => {
        const { parseCLI } = await import('vitest/node')
        return (flags: ReadonlyArray<string>): ReadonlyArray<string> => parseCLI(['vitest', 'run', ...flags], { allowUnknownOptions: true }).filter
      })
    : (_flags: ReadonlyArray<string>): ReadonlyArray<string> => []
  const planned = scopePlan({ root, args, plugins: yield* pluginFolders(root), fleet, ci, filtersAfterFlags })
  if (planned._tag === 'Help') return yield* Console.log(usage)
  if (planned._tag === 'Usage') return yield* new UsageError({ message: planned.message, hint: planned.hint })

  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const code = yield* Effect.scoped(
    Effect.gen(function* () {
      const command = ChildProcess.make(
        'node',
        [path.join(root, 'node_modules/vitest/vitest.mjs'), 'run', '--project', 'unit', ...planned.filters, ...planned.flags],
        { cwd: root, stdin: 'inherit', stdout: 'inherit', stderr: 'inherit' },
      )
      const handle = yield* spawner.spawn(command)

      return Number(yield* handle.exitCode)
    }),
  )
  yield* (yield* Host).setExitCode(code)
})

const reported = (error: UsageError) => Effect.andThen(Console.error(`${error.message}\n${error.hint}`), Effect.fail(error))

if (import.meta.main) NodeRuntime.runMain(program.pipe(Effect.catchTag('UsageError', reported), Effect.provide(Layer.mergeAll(NodeServices.layer, layerNode))))
