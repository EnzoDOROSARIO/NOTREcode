import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@maocode/design/css'
import { IslandEvents, IslandParams, type IslandModule } from '@maocode/web-plugin'
import { KernelClient } from '@maocode/web-plugin/client'
import { describeError } from '@maocode/web-plugin/errors'
import { Effect, Schema } from 'effect'
import { PlanView, todosGet } from '../contracts.ts'

/**
 * The plan's pinned step in the composer's dock (`thread.composer.dock`): "Step 2 of 5 · Fix the rounding bug · 12s",
 * opening the whole plan with a glyph and how long each step took. It replaces `ui/pinned-step.js`, a v1 module loaded
 * from the plugin's `ui/` folder on the deprecation host (plans/17 DC5): the chip is an Effect UI island now, so it is
 * part of the page's own tree, styled by YumCSS and drawn from the plugin's `./ui/plan` export.
 *
 * It reads the thread it was given (`todos.get`), once when it starts and again each time it opens, and never polls: a
 * plan is written by the turn, and reopening is what a person does to see it move. Two instances are two threads (the
 * shell keys a slot item by panel and thread), so one never shows the other's plan.
 */

export const PlanStepMessage = UiSchema.TaggedEnum({
  Loaded: { plan: PlanView },
  /** A read this page may not make, or a server that does not serve the plugin: the chip becomes its retry. */
  Failed: { message: Schema.String },
  /** A press on the retry: it reads the plan again, and never toggles a list it did not open. */
  Retried: {},
  Clicked: {},
})

/** `todos.get` for the thread this slot item was mounted on: once at mount, again on each open. */
export class LoadPlan extends Command.Service<LoadPlan>()('plan-step/LoadPlan', {
  args: {},
  success: PlanStepMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const params = yield* IslandParams
      const threadId = params['threadId'] ?? ''
      return () =>
        threadId === ''
          ? Effect.succeed(PlanStepMessage.Failed({ message: 'This header was mounted without a thread; open the thread to see its plan.' }))
          : client.invoke(todosGet, { threadId }).pipe(
              Effect.match({
                onSuccess: plan => PlanStepMessage.Loaded({ plan }),
                onFailure: error => PlanStepMessage.Failed({ message: `The plan could not be read (${describeError(error)}). Click to retry.` }),
              }),
            )
    }),
  )
}

/** How long a step took, in the words the plan uses: `12s`, `3m 05s`, `1h 20m`. */
const duration = (ms: number | null): string => {
  if (ms === null) return ''
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return `${String(seconds)}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${String(minutes)}m ${String(seconds % 60).padStart(2, '0')}s`
  return `${String(Math.floor(minutes / 60))}h ${String(minutes % 60).padStart(2, '0')}m`
}

const glyph = { completed: '✓', in_progress: '●', pending: '○' } as const
const statusLabel = { completed: 'done', in_progress: 'in progress', pending: 'pending' } as const

const styles = {
  wrap: css.class({ position: 'relative', display: 'inline-flex', alignItems: 'center' }),
  // A pill, not a filled button: the header row is quiet, and a phone still gets its 44 px target (DESIGN.md, Phone 2).
  chip: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    boxSizing: 'border-box',
    minHeight: '44px',
    maxWidth: 'min(320px, 60vw)',
    paddingInline: 2,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'full',
    backgroundColor: 'transparent',
    color: 'fg',
    fontFamily: 'sans',
    fontSize: 'sm',
    lineHeight: 'snug',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
  }),
  // The step's words and its time are what a narrow header row cannot hold, so a phone keeps the counter and the list
  // carries the rest: the header never overflows the phone (DESIGN.md, Phone 4) and never truncates the pill to a stub.
  detail: css.class({ phone: { display: 'none' } }),
  // Below the chip: the thread header is at the top of the page, and the viewport edge bounds it.
  list: css.class({
    position: 'absolute',
    zIndex: '10',
    left: 0,
    top: 'calc(100% + 4px)',
    boxSizing: 'border-box',
    margin: 0,
    paddingBlock: 1,
    paddingInline: 2,
    width: 'min(340px, 88vw)',
    maxHeight: '60vh',
    phone: { width: 'calc(100vw - 24px)' },
    overflowY: 'auto',
    display: 'flex',
    flexDirection: 'column',
    listStyle: 'none',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    color: 'fg',
    boxShadow: 'popover',
  }),
  // A seat, not a control: a step is read, never clicked, and a phone still reads it at 44 px.
  row: css.class({
    display: 'flex',
    alignItems: 'baseline',
    gap: 1,
    minHeight: '24px',
    fontSize: 'sm',
    phone: { minHeight: '44px', alignItems: 'center' },
  }),
  status: css.class({ flex: '0 0 auto', width: '12px', color: 'fg-muted' }),
  content: css.class({ flex: '1 1 0px', minWidth: 0, overflowWrap: 'anywhere' }),
  contentDone: css.class({ flex: '1 1 0px', minWidth: 0, color: 'fg-muted', textDecoration: 'line-through', overflowWrap: 'anywhere' }),
  elapsed: css.class({ flex: '0 0 auto', fontFamily: 'mono', fontSize: '2xs', color: 'fg-muted' }),
  retry: css.class({ fontSize: 'sm', color: 'fg-muted' }),
}

const PlanStepModel = Schema.Struct({
  /** What the last read answered; `null` before the first one and after a thread this header was not given. */
  plan: Schema.NullOr(PlanView),
  open: Schema.Boolean,
  /** Why the last read failed, shown in the chip's title and, when there is no plan, as its label. */
  error: Schema.String,
})

/** The step in flight, or nothing once every step is done. */
const activeStep = (plan: PlanView) => (plan.current === null ? undefined : plan.steps[plan.current - 1])

const chipText = (model: typeof PlanStepModel.Type): string => {
  if (model.plan === null) return model.error === '' ? 'Plan' : 'Plan unavailable — retry'
  const step = activeStep(model.plan)
  return [model.plan.label, step?.content, step === undefined ? '' : duration(step.elapsedMs)].filter(part => part !== '' && part !== undefined).join(' · ')
}

const PlanStepDef = Html.component({ name: 'PlanStep', model: PlanStepModel, message: PlanStepMessage, events: IslandEvents })

export const PlanStepNoDeps = PlanStepDef.make({
  // One read at mount: from then on a person's open is the only thing that asks again, so the chip costs no timer.
  init: $ => $.set({ plan: null, open: false, error: '' }).run(LoadPlan.make()),
  update: {
    Loaded: ($, { plan }) => $.evolve({ plan, error: '' }),
    Failed: ($, { message }) => $.evolve({ error: message }),
    // A retry reads the plan whatever it is showing: a failure that kept the plan is not a list to close.
    Retried: $ => $.run(LoadPlan.make()),
    // Opening re-reads the plan, because the turn moves it; closing reloads nothing, so the chip is quiet on a close.
    Clicked: $ => ($.model.open ? $.evolve({ open: false }) : $.evolve({ open: true }).run(LoadPlan.make())),
  },
  view: (h, model) => {
    // Nothing to pin: no plan yet for this thread, or every step done and the list closed. A failed read is never
    // silent — it is the retry below — so a person can tell "no plan" from "could not read it".
    if (model.plan !== null && (model.plan.total === 0 || (model.plan.done && !model.open))) return h.span.attr('data-agent-plan', 'empty').attr('hidden', '')
    if (model.plan === null && model.error === '') return h.span.attr('data-agent-plan', 'loading').attr('hidden', '')
    if (model.plan === null)
      return h.div
        .attr('data-agent-plan', 'pinned')
        .class(styles.wrap)
        .children(
          Button(h, { onPress: PlanStepMessage.Retried() })
            .attr('data-agent-plan-action', 'retry')
            .attr('title', model.error)
            .class(styles.chip, styles.retry)
            .children('Plan unavailable — retry'),
        )
    const plan = model.plan
    const step = activeStep(plan)
    return h.div
      .attr('data-agent-plan', 'pinned')
      .class(styles.wrap)
      .children(
        Button(h, { onPress: PlanStepMessage.Clicked() })
          .attr('aria-expanded', model.open ? 'true' : 'false')
          .attr('aria-label', `Plan: ${chipText(model)}`)
          .attr('title', chipText(model))
          .class(styles.chip)
          .children(
            model.plan.label,
            step === undefined
              ? []
              : h.span.class(styles.detail).children(` · ${step.content}${step.elapsedMs === null ? '' : ` · ${duration(step.elapsedMs)}`}`),
          ),
        // The plan read once survives a failed refresh, and the retry beside it says why it may be out of date.
        model.error === ''
          ? []
          : Button(h, { onPress: PlanStepMessage.Retried() })
              .attr('data-agent-plan-action', 'retry')
              .attr('title', model.error)
              .class(styles.chip, styles.retry)
              .children('Plan may be out of date — retry'),
        model.open
          ? h.ol
              .class(styles.list)
              .attr('aria-label', 'Plan steps')
              .children(
                ...plan.steps.map((each, index) =>
                  h.li
                    .key(String(index))
                    .attr('data-status', each.status)
                    .attr('data-current', each === step ? '' : undefined)
                    .class(styles.row)
                    .children(
                      h.span.class(styles.status).attr('aria-label', statusLabel[each.status]).children(glyph[each.status]),
                      h.span.class(each.status === 'completed' ? styles.contentDone : styles.content).children(each.content),
                      // A step that never started has no time to show: an empty seat says nothing rather than "0s".
                      each.elapsedMs === null ? [] : h.span.class(styles.elapsed).attr('data-elapsed', '').children(duration(each.elapsedMs)),
                    ),
                ),
              )
          : [],
      )
  },
})

/** The chip on Effect UI: every read goes through the page's own connection, as the kernel checks it. */
export const PlanStep = PlanStepNoDeps.pipe(Component.provide([LoadPlan.layer], { local: true }))

/** What the chip tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const PlanStepEvents = IslandEvents

export default { component: PlanStep, events: PlanStepEvents } satisfies IslandModule
