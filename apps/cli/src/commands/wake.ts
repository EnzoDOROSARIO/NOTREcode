import { presentation } from '@maocode/cli-plugin/presentation'
import { type Fire, triggersRun, type WakeInput, wakeMe, wakeThreadOf } from '@maocode/triggers/contracts'
import { Effect, Stream } from 'effect'
import { withCaller } from '../caller.ts'
import { cliErrors } from '../errors.ts'
import { Output, render, renderElement } from '../output.ts'
import type { RemoteTarget } from '../remote-flags.ts'
import { withCliRuntime } from '../runtime.ts'

/** Triggers and delegation are runtime built-ins: managing them needs no model, tool or agent capability. */
const core = { capabilities: [] } as const

/** One fire as the supervisor prints it: the outcome word carries the meaning and the glyph only repeats it. */
const fireLine = (fire: Fire) =>
  `${presentation.statusLabel(fire.outcome === 'fired' ? 'ok' : 'warning', { word: fire.outcome })} ${fire.triggerId} · ${fire.reason}`

export type WakeOptions = Omit<WakeInput, 'threadId'> & { readonly threadId: string }

/**
 * `mao wake <thread> on <source> [target] [flags]`: one trigger whose action wakes the thread's agent. It prints what it
 * created as one block — the source, the thread it wakes, when it runs — then the one command that reads its history,
 * which is the only thing a person needs next.
 */
const wake = (target: RemoteTarget, options: WakeOptions) =>
  withCaller(target, core, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const result = yield* caller.invoke(wakeMe, options).pipe(Effect.mapError(cliErrors.renderError))
      yield* render(
        result,
        Effect.gen(function* () {
          const trigger = result.trigger
          const thread = wakeThreadOf(trigger.action)
          yield* out.line(presentation.statusLabel('ok', { word: `created trigger ${trigger.id}` }))
          for (const line of presentation.keyValues([
            { key: 'source', value: `${trigger.source.type} · ${trigger.summary}${trigger.once ? ' (once)' : ''}` },
            { key: 'wakes', value: thread },
            ...(trigger.source.type === 'webhook' ? [{ key: 'deliveries', value: `POST <mao serve address>/hooks/${trigger.id}` }] : []),
            { key: 'runs', value: 'while `mao serve` (or `mao triggers run`) is up' },
            { key: 'next', value: `mao triggers history ${trigger.id}` },
          ]))
            yield* out.line(line)
        }),
      )
    }),
  )

/** The supervisor in the foreground: every enabled trigger fires while this runs; each fire is one line (JSONL with --json). */
const run = () =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        yield* out.status('running every enabled trigger; Ctrl-C stops.')
        yield* kernel.stream(triggersRun, {}).pipe(
          Stream.runForEach(fired => renderElement(fired, out.line(fireLine(fired)))),
          Effect.mapError(cliErrors.renderError),
        )
      }),
    {},
  )

export const triggers = { wake, run }
