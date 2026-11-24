import { contribute, CurrentInvocation, definePlugin, Kernel } from '@maocode/kernel'
import { RunScope } from '@maocode/runs'
import { RuntimeConfig } from '@maocode/runtime'
import { shellRun, workspaceRoot } from '@maocode/tools-core/contracts'
import { Effect, Option } from 'effect'

/** The variables a turn's shell commands see, so a nested `mao` call targets the same thread, run and project by default. */
export const contextVariables = ['MAO_THREAD_ID', 'MAO_RUN_ID', 'MAO_PROJECT', 'MAO_WORKSPACE', 'MAO_HOME', 'MAO_CLI'] as const

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`

/**
 * How a nested call reaches this CLI: the compiled binary itself, or `node <entry>` when running from a script
 * (sources or the bundle). Read once at the adapter: Effect has no service for the process's own argv.
 */
const cliCommand = (): string => {
  const entry = globalThis.process.argv[1]
  const runtime = globalThis.process.execPath
  if (entry === undefined || !/\.(?:[cm]?[jt]s)$/u.test(entry)) return runtime
  return `${runtime} ${entry}`
}

/**
 * Exports the turn's context into every `shell.run` (BB's `BB_THREAD_ID` pattern, plan 13 §4.13). It wraps the call
 * (`around`) rather than rewriting it in `prepare`: the kernel re-admits a prepared input, so a rewritten command would
 * no longer match the approval a person gave for the command the agent wrote. The prefix only adds
 * `export NAME='value';` for the values this call has (a call outside a turn has no thread or run), all quoted.
 */
export const contextEnvPlugin = (options: { readonly project: string }) =>
  definePlugin({
    id: 'cli-context-env',
    version: '0.1.0',
    setup: Effect.gen(function* () {
      const config = yield* RuntimeConfig
      const cli = cliCommand()
      return [
        contribute(shellRun).around({
          name: 'context-env',
          band: 'innermost',
          wrap: next => input =>
            Effect.gen(function* () {
              const invocation = yield* CurrentInvocation
              const run = yield* Effect.serviceOption(RunScope)
              const kernel = yield* Kernel
              const root = yield* kernel.invoke(workspaceRoot, {}).pipe(Effect.option)
              const values: ReadonlyArray<readonly [string, string | undefined]> = [
                ['MAO_THREAD_ID', invocation.scope.thread],
                ['MAO_RUN_ID', Option.getOrUndefined(Option.map(run, scope => scope.runId))],
                ['MAO_PROJECT', invocation.scope.project ?? options.project],
                ['MAO_WORKSPACE', Option.getOrUndefined(Option.map(root, found => found.root))],
                ['MAO_HOME', config.home],
                ['MAO_CLI', cli],
              ]
              const exports = values.flatMap(([name, value]) => (value === undefined ? [] : [`export ${name}=${quote(value)};`]))
              return yield* next({
                command: `${exports.join(' ')} ${input.command}`,
                ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
                ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
                ...(input.background === undefined ? {} : { background: input.background }),
              })
            }),
        }),
      ]
    }),
  })
