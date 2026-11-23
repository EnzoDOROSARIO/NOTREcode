/**
 * One process = one kernel. Tests spawn this file, kill it with SIGKILL, and spawn it again on the
 * same journal to prove recovery. Prints one JSON object per line on stdout.
 */
import { parseArgs } from 'node:util'
import { contribute, definePlugin, Kernel, layer } from '@maocode/kernel'
import { Effect, Schema } from 'effect'
import { agentPlugin, approvalPolicyPlugin } from './agent-plugins.ts'
import { durableRunsPlugin } from './durable-runs.ts'
import { runsResume, runsSignal, runsStart, toolsExecute } from './operations.ts'

const { values } = parseArgs({
  options: {
    db: { type: 'string' },
    command: { type: 'string' },
    'run-id': { type: 'string' },
    prompt: { type: 'string', default: '' },
    file: { type: 'string', default: '' },
    'pause-before': { type: 'string' },
    'pause-after': { type: 'string' },
    'agent-version': { type: 'string', default: '1.0.0' },
    'signal-kind': { type: 'string', default: 'approve' },
    'signal-id': { type: 'string', default: 'signal-1' },
    'accept-drift': { type: 'boolean', default: false },
  },
})

const emit = (event: Record<string, unknown>) => Effect.sync(() => process.stdout.write(`${JSON.stringify(event)}\n`))

/** `Effect.never` holds no timer, so Node would exit on its own before the test's SIGKILL lands. */
const hang = Effect.andThen(Effect.sleep('1 hour'), Effect.die('crash point was not killed'))

/** Test-only seam, added as a plugin: the run under test is unchanged. */
const crashPoints = definePlugin({
  id: 'crash-points',
  version: '1.0.0',
  setup: Effect.succeed([
    contribute(toolsExecute).around({
      name: 'pause',
      band: 'outermost',
      wrap: next => input =>
        Effect.gen(function* () {
          const key = input.idempotencyKey.split('/').at(-1)
          if (key === values['pause-before']) {
            yield* emit({ type: 'paused', at: 'before', key })
            return yield* hang
          }
          const result = yield* next(input)
          yield* emit({ type: 'tool-executed', key, outcome: result.outcome })
          if (key === values['pause-after']) {
            yield* emit({ type: 'paused', at: 'after-side-effect', key })
            return yield* hang
          }
          return result
        }),
    }),
  ]),
})

const Command = Schema.Literals(['start', 'resume', 'signal'])
const SignalKind = Schema.Literals(['approve', 'reject', 'cancel'])

const main = Effect.gen(function* () {
  const kernel = yield* Kernel
  const runId = values['run-id'] ?? 'run-1'
  const command = Schema.decodeUnknownSync(Command)(values.command)
  if (command === 'signal') {
    const kind = Schema.decodeUnknownSync(SignalKind)(values['signal-kind'])
    const result = yield* kernel.invoke(runsSignal, { runId, signalId: values['signal-id'], kind, by: 'alice', reason: `${kind} from test` })
    return yield* emit({ type: 'signal', ...result })
  }
  const outcome =
    command === 'start'
      ? yield* kernel.invoke(runsStart, { runId, prompt: values.prompt, path: values.file })
      : yield* kernel.invoke(runsResume, { runId, acceptDrift: values['accept-drift'] })
  yield* emit({ type: 'outcome', ...outcome })
}).pipe(
  Effect.catch(error => emit({ type: 'error', tag: error._tag, error })),
  Effect.provide(
    layer([
      agentPlugin({ version: values['agent-version'] }),
      approvalPolicyPlugin,
      durableRunsPlugin({ journal: { path: values.db ?? 'runs.sqlite' } }),
      crashPoints,
    ]),
  ),
)

await Effect.runPromise(main)
