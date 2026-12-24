import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it, vi } from '@effect/vitest'
import { accountsAdd } from '@notrecode/ai-accounts/contracts'
import { builtCli } from '@notrecode/cli-testing/served'
import { evalsRun, type EvalTask } from '@notrecode/evals/contracts'
import { Host } from '@notrecode/host'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { HomeSecrets } from '@notrecode/runtime-contracts/secrets'
import { Effect, FileSystem, Path } from 'effect'
import { scratch, session } from './evals-session.ts'

const key = 'made-up-probe-key'

/**
 * Counts where the key is: the shell's own environment, then the environment and the arguments of every process above it.
 * It writes counts, never a value. The brackets keep the pattern itself from matching, as the shell's arguments hold it.
 */
const look = [
  "k='made-up-probe-[k]ey'",
  'own=$(env | grep -c "$k")',
  'p=$PPID; seen=0; environments=0; arguments=0',
  'while [ "${p:-0}" -gt 1 ]; do',
  '  seen=$((seen+1))',
  '  if [ -r "/proc/$p/environ" ]; then tr "\\0" "\\n" < "/proc/$p/environ"; else ps eww -o command= -p "$p"; fi | grep -q "$k" && environments=$((environments+1))',
  '  ps ww -o args= -p "$p" | grep -q "$k" && arguments=$((arguments+1))',
  '  p=$(ps -o ppid= -p "$p" | tr -d " ")',
  'done',
  'echo "own=$own environments=$environments arguments=$arguments" > found.txt',
  // Nothing found counts only when there was a process to look at.
  '[ "$seen" -gt 0 ] && echo yes > looked.txt',
].join('\n')

const probe: EvalTask = {
  id: 'probe',
  title: 'A run that looks for the key that pays for it',
  prompt: 'Look.',
  files: {},
  scorers: [{ type: 'file-equals', path: 'looked.txt', content: 'yes\n' }],
  tokenGuess: { input: 1000, output: 100 },
}
const turns = [{ toolCalls: [{ id: 'c1', name: 'shell_run', params: { command: look } }] }, { text: ['Done.'] }]

describe('what a run can read', () => {
  it.live(
    'the shell of an agent an API account pays for finds the key in no environment and no argument, its parents’ included',
    () =>
      Effect.gen(function* () {
        const host = yield* Host
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const notre = yield* builtCli
        const dirs = yield* scratch
        yield* HomeSecrets.write({ directory: path.join(dirs.home, 'secrets'), alias: 'PROBE', value: key })
        // The server holds the key as a variable too: that is how a run used to get it.
        yield* Effect.acquireRelease(
          Effect.sync(() => vi.stubEnv('NOTRECODE_SECRET_PROBE', key)),
          () => Effect.sync(() => vi.unstubAllEnvs()),
        )
        // The paid turn is real but for its model: this `notre` answers it from a script, so nothing leaves the machine.
        const script = path.join(dirs.home, 'turns.json')
        yield* fs.writeFileString(script, JSON.stringify(turns))
        const scripted = [
          'case " $* " in *" -p "*)',
          `  export NOTRECODE_SCRIPTED_MODEL='${script}'`,
          '  for a; do shift; [ "$a" = openai/m ] && a=scripted/default; set -- "$@" "$a"; done;;',
          'esac',
          `exec '${host.execPath}' --no-warnings '${notre}' "$@"`,
        ].join('\n')
        yield* session(
          {
            home: dirs.home,
            evals: { scratchRoot: dirs.runs, tasks: [probe], accounts: ['probe'], cli: { command: '/bin/sh', args: ['-c', scripted, 'notre'] } },
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* kernel.invokeEncoded('plugins.enable', { id: 'ai-accounts' })
            yield* kernel.invoke(accountsAdd, { id: 'probe', kind: 'api', provider: 'openai', secret: 'secret:PROBE' })
            const ran = yield* kernel.invoke(evalsRun, {
              configs: [{ label: 'paid', model: 'openai/m', price: { inputPerMillion: 1, outputPerMillion: 1 } }],
              budgetMicros: 1_000_000,
              acceptTotalMicros: 1_000_000,
              keep: true,
            })
            const files = ran.results[0]?.submission?.files ?? {}
            assert.strictEqual(files['looked.txt'], 'yes\n', ran.results[0]?.detail)
            assert.strictEqual(files['found.txt'], 'own=0 environments=0 arguments=0\n')
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // The time a run takes is explained in `evals.system.test.ts`.
    240_000,
  )
})
