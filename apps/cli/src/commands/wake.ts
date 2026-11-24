import { type Fire, type Trigger, triggersRemove, triggersRun, type WakeInput, wakeMe } from '@maocode/triggers/contracts'
import { Effect, Stream } from 'effect'
import { cliErrors } from '../errors.ts'
import { formats } from '../format.ts'
import { Output, render, renderElement } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'

/** Triggers and delegation are runtime built-ins: managing them needs no model, tool or agent capability. */
const core = { capabilities: [] } as const

const triggerLine = (trigger: Trigger) =>
  `${trigger.id}\t${trigger.enabled ? 'on' : 'off'}\t${trigger.source.type}\t${trigger.summary}\t${trigger.fires} fire${trigger.fires === 1 ? '' : 's'}\t${trigger.name}`

const fireLine = (fire: Fire) => `${formats.isoTime(fire.at)}\t${fire.outcome}\t${fire.triggerId}\t${fire.reason}`

export type WakeOptions = Omit<WakeInput, 'threadId'> & { readonly threadId: string }

/** `mao wake <thread> on <source> [target] [flags]`: one trigger whose action wakes the thread's agent. */
const wake = (options: WakeOptions) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const result = yield* kernel.invoke(wakeMe, options).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          result,
          Effect.gen(function* () {
            yield* out.line(triggerLine(result.trigger))
            yield* out.status(`${result.summary}`)
            if (result.trigger.source.type === 'webhook') yield* out.status(`deliveries: POST <mao serve address>/hooks/${result.trigger.id}`)
            yield* out.status('fires while `mao serve` (or `mao triggers run`) runs; see why with `mao triggers history ' + result.trigger.id + '`')
          }),
        )
      }),
    core,
  )

const remove = (id: string, confirm: boolean) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        if (!confirm)
          return yield* Effect.fail(
            cliErrors.failure(
              `removing trigger ${id} deletes its definition`,
              `Pass --confirm, or disable it instead: mao triggers disable ${id}`,
              'missing_required',
            ),
          )
        const removed = yield* kernel.invoke(triggersRemove, { id, confirm: true }).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(removed, out.line(removed.removed ? `removed ${id}; its history stays (mao triggers history ${id}).` : `no trigger ${id}.`))
      }),
    core,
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

export const triggers = { wake, remove, run }
