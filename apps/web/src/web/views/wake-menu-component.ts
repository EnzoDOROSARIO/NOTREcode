import { Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Schema, Stream } from 'effect'
import { classes, inlineError, phoneTargets, truncate } from '../design/common.ts'
import { css } from '../design/css.ts'
import { iconMasks } from '../icons.ts'
import { buttonClasses } from '../ui/button-classes.ts'
import { adoptDrawn } from './echoes.ts'
import { Choice, WakeMenuFacts, wakeMenuChannels } from './wake-menu-facts.ts'

/**
 * "Wake me when…" on the thread header as an Effect UI component (`plans/work/effect-ui-phase4.md`, 3b.4): the
 * button, and the menu that schedules (`wake.me`), lists and cancels the thread's wake-ups. The thread panel keeps the
 * menu's state and publishes it on the tab's own channel (`wake-menu-facts.ts`); the menu draws it and reports what
 * the person chose. The pull request field keeps the person's own typing ahead of the panel's draw (`echoes.ts`).
 */

const WakeMenuProps = Schema.Struct({
  /** The layout's panel id: the channel the thread panel publishes this tab's menu on. */
  panel: Schema.String,
})

export const WakeMenuMessage = UiSchema.TaggedEnum({
  Received: { facts: WakeMenuFacts },
  ClickedButton: {},
  PressedEscape: {},
  Chose: { choice: Choice },
  TypedPr: { value: Schema.String },
  ClickedCancel: { id: Schema.String },
})

/** What the menu asks the thread panel to do: the same messages its Foldkit menu sent. */
export const WakeMenuEvents = UiSchema.TaggedEnum({
  Toggled: { threadId: Schema.String },
  Closed: {},
  Chose: { choice: Choice },
  TypedPr: { value: Schema.String },
  Cancelled: { id: Schema.String },
})

const WakeMenuModel = Schema.Struct({ facts: WakeMenuFacts, pr: Schema.String, prEchoes: Schema.Array(Schema.String) })

const styles = {
  anchor: css.class({ position: 'relative', display: 'inline-flex', flex: 'none' }),
  button: css.class({ width: '30px', minWidth: '30px', height: '30px', minHeight: '30px', padding: 0 }),
  panel: css.class({
    position: 'absolute',
    top: '100%',
    right: 0,
    zIndex: 20,
    display: 'grid',
    gap: 0.5,
    width: '280px',
    marginTop: 0.75,
    padding: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    boxShadow: 'raised',
    // Fixed to the screen's sides but at its static place under the button: below the header, wherever the shell puts it.
    phone: { position: 'fixed', width: 'auto', $raw: { top: 'auto', right: '8px', left: '8px', marginTop: '48px' } },
  }),
  heading: css.class({ margin: 0, paddingInline: 1, paddingBlock: 0.5, color: 'fg-muted', fontSize: 'xs', fontWeight: 'medium' }),
  option: css.class({ justifyContent: 'flex-start', width: '100%' }),
  pr: css.class({ display: 'flex', gap: 0.5, paddingInline: 0.5 }),
  field: css.class({
    flex: 1,
    minWidth: 0,
    $raw: { padding: '4px 8px' },
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg',
    color: 'fg',
    fontSize: 'sm',
  }),
  wakes: css.class({
    display: 'grid',
    gap: 0.25,
    margin: 0,
    padding: 0,
    listStyle: 'none',
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'border',
    paddingTop: 0.5,
  }),
  wake: css.class({ display: 'flex', alignItems: 'center', gap: 0.5, paddingInline: 1, fontSize: 'sm' }),
  summary: css.class({ flex: 1, minWidth: 0 }),
}

const prPattern = /^[\w.-]+\/[\w.-]+#\d+$/u

const WakeMenuDef = Html.component({
  name: 'WakeMenu',
  props: WakeMenuProps,
  model: WakeMenuModel,
  message: WakeMenuMessage,
  events: WakeMenuEvents,
})

export const WakeMenu = WakeMenuDef.make({
  init: $ => {
    const facts = wakeMenuChannels.of($.props.panel).current()
    return $.set({ facts, pr: facts.pr, prEchoes: [] })
  },
  subscriptions: $ => [Subscription.make('facts', wakeMenuChannels.of($.props.panel).changes.pipe(Stream.map(facts => WakeMenuMessage.Received({ facts }))))],
  update: {
    Received: ($, { facts }) => {
      const pr = adoptDrawn({ drawn: facts.pr, field: $.model.pr, echoes: $.model.prEchoes })
      return $.set({ facts, pr: pr.field, prEchoes: pr.echoes })
    },
    ClickedButton: $ => $.emit(WakeMenuEvents.Toggled({ threadId: $.model.facts.threadId })),
    PressedEscape: $ => $.emit(WakeMenuEvents.Closed()),
    Chose: ($, { choice }) => $.emit(WakeMenuEvents.Chose({ choice })),
    TypedPr: ($, { value }) => $.evolve({ pr: value, prEchoes: [...$.model.prEchoes, value] }).emit(WakeMenuEvents.TypedPr({ value })),
    ClickedCancel: ($, { id }) => $.emit(WakeMenuEvents.Cancelled({ id })),
  },
  view: (h, model) => {
    const facts = model.facts
    if (facts.threadId === '') return h.span
    const id = (base: string) => (facts.scope === '' ? base : `${base}--${facts.scope}`)
    const option = (optionId: string, label: string, choice: Choice) =>
      h.button
        .attr('type', 'button')
        .attr('id', id(optionId))
        .attr('role', 'menuitem')
        .class(classes(buttonClasses.ghostSm, styles.option))
        .disabled(facts.busy)
        .on('click', WakeMenuMessage.Chose({ choice }))
        .children(label)
    const prTarget = model.pr.trim()
    const panel = h.div
      .attr('id', id('wake-menu'))
      .class(classes(styles.panel, phoneTargets))
      .attr('role', 'menu')
      .attr('aria-label', 'Wake me when…')
      .children(
        h.p.class(styles.heading).children('Wake me when…'),
        option('wake-30m', 'In 30 minutes', { on: 'timer', target: '30m' }),
        option('wake-2h', 'In 2 hours', { on: 'timer', target: '2h' }),
        ...(facts.runId === '' || !facts.runActive ? [] : [option('wake-run', 'This run finishes', { on: 'run', target: facts.runId })]),
        h.div.class(styles.pr).children(
          h.input
            .attr('type', 'text')
            .attr('id', id('wake-pr'))
            .class(styles.field)
            .attr('aria-label', 'Pull request, owner/repo#number')
            .attr('placeholder', 'owner/repo#12')
            .value(model.pr)
            .on('input', ({ value }) => WakeMenuMessage.TypedPr({ value })),
          h.button
            .attr('type', 'button')
            .attr('id', id('wake-pr-merged'))
            .class(buttonClasses.ghostSm)
            .disabled(facts.busy || !prPattern.test(prTarget))
            .on('click', WakeMenuMessage.Chose({ choice: { on: 'pr', target: prTarget, event: 'merged' } }))
            .children('PR merged'),
        ),
        ...(facts.wakes.length === 0
          ? []
          : [
              h.ul
                .attr('id', id('wake-list'))
                .class(styles.wakes)
                .attr('aria-label', 'Scheduled wakes')
                .children(
                  ...facts.wakes.map(wake =>
                    h.li
                      .key(wake.id)
                      .class(styles.wake)
                      .attr('data-trigger', wake.id)
                      .children(
                        h.span.class(classes(styles.summary, truncate)).attr('title', wake.summary).children(wake.summary),
                        h.button
                          .attr('type', 'button')
                          .class(buttonClasses.ghostSm)
                          .attr('title', `Cancel: ${wake.summary}`)
                          .disabled(facts.busy)
                          .on('click', WakeMenuMessage.ClickedCancel({ id: wake.id }))
                          .children(h.span.class(iconMasks.close).attr('aria-hidden', 'true'), 'Cancel'),
                      ),
                  ),
                ),
            ]),
        ...(facts.error === '' ? [] : [h.p.attr('id', id('wake-error')).class(inlineError).attr('role', 'alert').children(facts.error)]),
      )
    // Escape closes an open menu from the button too, as a menu button does: while the wakes load the choices are
    // disabled, so focus cannot move into the menu and stays on the button that opened it.
    return h.div
      .class(styles.anchor)
      .on('keydown', ({ key }) => (facts.open && key === 'Escape' ? WakeMenuMessage.PressedEscape() : undefined), { preventDefault: true })
      .children(
        h.button
          .attr('type', 'button')
          .attr('id', id('wake-button'))
          .class(classes(buttonClasses.icon, styles.button))
          .attr('aria-label', 'Wake me when…')
          .attr('title', 'Wake me when…')
          .attr('aria-expanded', facts.open ? 'true' : 'false')
          .attr('aria-haspopup', 'menu')
          .attr('aria-controls', id('wake-menu'))
          .attr('data-count', String(facts.wakes.length))
          .on('click', WakeMenuMessage.ClickedButton())
          .children(h.span.class(iconMasks.clock).attr('aria-hidden', 'true')),
        ...(facts.open ? [panel] : []),
      )
  },
})
