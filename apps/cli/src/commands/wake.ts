import {
  type Fire,
  type Trigger,
  triggersDisable,
  triggersEnable,
  triggersFire,
  triggersGet,
  triggersHistory,
  triggersList,
  triggersRemove,
  triggersRun,
  triggersSources,
  type WakeInput,
  wakeMe,
} from '@maocode/triggers/contracts'
import { Effect, Schema, Stream } from 'effect'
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

const list = (options: { readonly enabled: boolean | undefined; readonly threadId: string | undefined }) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const triggers = yield* kernel
          .invoke(triggersList, {
            ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
            ...(options.threadId === undefined ? {} : { threadId: options.threadId }),
          })
          .pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          triggers,
          triggers.length === 0
            ? out.line('no triggers yet; `mao wake <thread> on timer 30m` creates one.')
            : Effect.forEach(triggers, trigger => out.line(triggerLine(trigger)), { discard: true }),
        )
      }),
    core,
  )

const show = (id: string) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const trigger = yield* kernel.invoke(triggersGet, { id }).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          trigger,
          Effect.flatMap(formats.prettyJson(trigger), text => out.line(text)),
        )
      }),
    core,
  )

const history = (options: { readonly id: string | undefined; readonly limit: number | undefined }) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const fires = yield* kernel
          .invoke(triggersHistory, {
            ...(options.id === undefined ? {} : { id: options.id }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          })
          .pipe(Effect.mapError(cliErrors.renderError))
        yield* render(fires, fires.length === 0 ? out.line('nothing fired yet.') : Effect.forEach(fires, fire => out.line(fireLine(fire)), { discard: true }))
      }),
    core,
  )

const sources = () =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const registered = (yield* kernel.invoke(triggersSources, {}).pipe(Effect.mapError(cliErrors.renderError))).toSorted((left, right) =>
          left.type.localeCompare(right.type),
        )
        yield* render(
          registered,
          Effect.forEach(registered, source => out.line(`${source.type}\t${source.description}`), { discard: true }),
        )
      }),
    core,
  )

const toggle = (id: string, enabled: boolean) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const trigger = yield* kernel.invoke(enabled ? triggersEnable : triggersDisable, { id }).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(trigger, out.line(triggerLine(trigger)))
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

const decodeData = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))

const fire = (options: { readonly id: string; readonly data: string | undefined; readonly summary: string | undefined; readonly dryRun: boolean }) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const data =
          options.data === undefined
            ? undefined
            : yield* decodeData(options.data).pipe(
                Effect.mapError(() => cliErrors.failure('--data is not JSON', `Quote it, e.g. --data '{"ref":"main"}'`, 'invalid_value')),
              )
        const fired = yield* kernel
          .invoke(triggersFire, {
            id: options.id,
            dryRun: options.dryRun,
            ...(data === undefined ? {} : { data }),
            ...(options.summary === undefined ? {} : { summary: options.summary }),
          })
          .pipe(Effect.mapError(cliErrors.renderError))
        yield* render(fired, out.line(fireLine(fired)))
      }),
    // A test fire runs the real action: waking an agent needs the agent loop and its models.
    {},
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

export const triggers = { wake, list, show, history, sources, toggle, remove, fire, run }
