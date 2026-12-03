import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@maocode/web-plugin'
import { classes, inlineError, truncate } from '@maocode/web-plugin/design'
import { stackIcons } from '@maocode/web-plugin/stack-card'
import { Clock, Effect, Option, Schema } from 'effect'
import { DelegationResults } from '../contracts.ts'

/**
 * DSH's "Subagent run completed 22:04" notice (owner round 11, r11-img4; `@dshfiles/chat` `turn-trigger.ts`, MIT): the
 * message `delegation.report` posts to the coordinator, drawn from its `delegation.results` part
 * (`timeline.part:delegation.results`) in place of its text. One quiet row per child that reported, with the run's
 * outcome in DSH's words and the time of the report; open, the child's closing message (scrollable, at most 320 px) and
 * Open thread, which opens the child's thread in a tab. A child resumed because it handed its task back is one line.
 *
 * Everything it draws travels with the slot (`IslandParams`: the part's `data` and the message's `at`): it reads nothing.
 */

const decodeResults = Schema.decodeUnknownOption(Schema.fromJsonString(DelegationResults))

/** How a run ended, in DSH's words (`message.trigger.subagent.*`). */
const outcome = (state: string): string => {
  if (state === 'completed') return 'Subagent run completed'
  if (state === 'failed') return 'Subagent run failed'
  if (state === 'cancelled') return 'Subagent run stopped'
  return 'Subagent run ended unexpectedly'
}

/** "22:04" today, "Dec 1, 22:04" another day: DSH's notice clock. */
const clockOf = (at: number, now: number): string => {
  const date = new Date(at)
  const time = date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  if (date.toDateString() === new Date(now).toDateString()) return time
  return `${date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${time}`
}

export const ResultsNoticeMessage = UiSchema.TaggedEnum({
  Loaded: { results: DelegationResults, at: Schema.Number, now: Schema.Number },
  Failed: { message: Schema.String },
  /** A child's row pressed: its closing message opens or closes. */
  Toggled: { runId: Schema.String },
  /** Open thread: the child's thread in a tab. */
  PressedOpen: { threadId: Schema.String },
})

/** The part this notice stands for, from the slot's params: decoded once, at mount. */
export class ReadResults extends Command.Service<ReadResults>()('results-notice/Read', { args: {}, success: ResultsNoticeMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const params = yield* IslandParams
      return () =>
        Effect.map(Clock.currentTimeMillis, now =>
          Option.match(decodeResults(params['data'] ?? ''), {
            onNone: () =>
              ResultsNoticeMessage.Failed({ message: 'This report of the subagents could not be read: open the Subagents panel for their results.' }),
            onSome: results => ResultsNoticeMessage.Loaded({ results, at: Number(params['at'] ?? '0'), now }),
          }),
        )
    }),
  )
}

const bot = css.class({
  display: 'inline-flex',
  flex: 'none',
  width: '14px',
  height: '14px',
  backgroundColor: 'currentColor',
  maskRepeat: 'no-repeat',
  maskPosition: 'center',
  maskSize: 'contain',
  maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M12 8V4H8'/%3E%3Crect width='16' height='12' x='4' y='8' rx='2'/%3E%3Cpath d='M2 14h2'/%3E%3Cpath d='M20 14h2'/%3E%3Cpath d='M15 13v2'/%3E%3Cpath d='M9 13v2'/%3E%3C/svg%3E")`,
})

const styles = {
  notices: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, margin: 0, padding: 0, listStyle: 'none' }),
  head: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    maxWidth: '100%',
    minHeight: '28px',
    marginLeft: '-1',
    paddingBlock: 0.25,
    paddingInline: 1,
    border: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    textAlign: 'left',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus' },
    '&[data-state="failed"]': { color: 'danger-ink' },
    '& > [data-part="notice-chevron"]': { width: '14px', height: '14px', color: 'fg-subtle', transform: 'rotate(90deg)' },
    '&[aria-expanded="true"] > [data-part="notice-chevron"]': { transform: 'rotate(-90deg)' },
    phone: { minHeight: '44px' },
  }),
  line: css.class({ display: 'flex', alignItems: 'center', gap: 1, minHeight: '28px', color: 'fg-muted', fontSize: 'sm', phone: { minHeight: '44px' } }),
  time: css.class({ flex: 'none', color: 'fg-subtle', fontSize: 'xs', fontVariantNumeric: 'tabular-nums' }),
  title: css.class({ minWidth: 0, color: 'fg-subtle' }),
  body: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    marginTop: 0.5,
    marginBottom: 1,
    $raw: { marginLeft: '6px' },
    paddingLeft: 2,
    borderLeftWidth: '1px',
    borderLeftStyle: 'solid',
    borderLeftColor: 'border',
  }),
  bodyHead: css.class({ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0, color: 'fg', fontSize: 'sm', fontWeight: 'medium' }),
  open: css.class({
    display: 'inline-flex',
    flex: 'none',
    alignItems: 'center',
    gap: 0.5,
    marginLeft: 'auto',
    minHeight: '28px',
    paddingInline: 0.75,
    border: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'xs',
    fontWeight: 'normal',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus' },
    phone: { minHeight: '44px', minWidth: '44px', justifyContent: 'center' },
  }),
  /** The closing message as the child wrote it, DSH's scrollable block: its own line breaks, never the whole thread. */
  text: css.class({
    maxHeight: '320px',
    margin: 0,
    overflow: 'auto',
    color: 'fg-muted',
    fontSize: 'sm',
    lineHeight: 'normal',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  }),
}

const ResultsNoticeModel = Schema.Struct({
  results: DelegationResults,
  at: Schema.Number,
  now: Schema.Number,
  open: Schema.Array(Schema.String),
  error: Schema.String,
})

const Def = Html.component({ name: 'SubagentResults', model: ResultsNoticeModel, message: ResultsNoticeMessage, events: IslandEvents })

export const ResultsNoticeNoDeps = Def.make({
  init: $ => $.set({ results: { children: [], resumed: [] }, at: 0, now: 0, open: [], error: '' }).run(ReadResults.make()),
  update: {
    Loaded: ($, { results, at, now }) => $.evolve({ results, at, now, error: '' }),
    Failed: ($, { message }) => $.evolve({ error: message }),
    Toggled: ($, { runId }) => $.evolve({ open: $.model.open.includes(runId) ? $.model.open.filter(each => each !== runId) : [...$.model.open, runId] }),
    PressedOpen: ($, { threadId }) => $.emit(IslandEvents.OpenPanel({ kind: 'thread', params: { threadId } })),
  },
  view: (h, model) => {
    const clock = model.at === 0 ? '' : clockOf(model.at, model.now)
    // A report of several children names each; one child's notice reads as DSH's, its title inside.
    const named = model.results.children.length + model.results.resumed.length > 1
    return h.ul
      .class(styles.notices)
      .attr('data-subagent-results', String(model.results.children.length))
      .children(
        ...model.results.children.map(child => {
          const open = model.open.includes(child.runId)
          const bodyId = `subagent-result-${child.runId}`
          return h.li.key(child.runId).children(
            h.button
              .attr('type', 'button')
              .class(styles.head)
              .attr('data-part', 'subagent-result')
              .attr('data-state', child.state)
              .attr('aria-expanded', open ? 'true' : 'false')
              .attr('aria-controls', bodyId)
              .attr('aria-label', `${outcome(child.state)}: ${child.title}${clock === '' ? '' : `, ${clock}`}`)
              .on('click', ResultsNoticeMessage.Toggled({ runId: child.runId }))
              .children(
                h.span.class(bot).attr('aria-hidden', 'true'),
                outcome(child.state),
                ...(named ? [h.span.class(classes(styles.title, truncate)).children(child.title)] : []),
                ...(clock === '' ? [] : [h.span.class(styles.time).children(clock)]),
                h.span.class(stackIcons.chevron).attr('data-part', 'notice-chevron').attr('aria-hidden', 'true'),
              ),
            open
              ? h.div
                  .attr('id', bodyId)
                  .class(styles.body)
                  .attr('data-part', 'subagent-result-body')
                  .children(
                    h.div.class(styles.bodyHead).children(
                      h.span.class(truncate).children(child.title),
                      h.button
                        .attr('type', 'button')
                        .class(styles.open)
                        .attr('data-part', 'subagent-result-open')
                        .on('click', ResultsNoticeMessage.PressedOpen({ threadId: child.threadId }))
                        .children('Open thread', h.span.class(stackIcons.external).attr('aria-hidden', 'true')),
                    ),
                    h.p
                      .class(styles.text)
                      .attr('tabindex', '0')
                      .attr('data-part', 'subagent-result-text')
                      .children(child.text === '' ? 'It ended without a closing message.' : child.text),
                  )
              : h.div.attr('id', bodyId).attr('hidden', ''),
          )
        }),
        ...model.results.resumed.map(child =>
          h.li
            .key(`resumed:${child.threadId}`)
            .class(styles.line)
            .attr('data-part', 'subagent-resumed')
            .children(
              h.span.class(bot).attr('aria-hidden', 'true'),
              'Subagent handed its task back, resumed',
              h.span.class(classes(styles.title, truncate)).children(child.title),
              h.button
                .attr('type', 'button')
                .class(styles.open)
                .on('click', ResultsNoticeMessage.PressedOpen({ threadId: child.threadId }))
                .children('Open thread'),
            ),
        ),
        model.error === '' ? null : h.li.class(inlineError).attr('role', 'alert').children(model.error),
      )
  },
})

/** Each notice reads its own slot's params (`local`): a shared layer would read the first notice's for all. */
export const ResultsNotice = ResultsNoticeNoDeps.pipe(Component.provide([ReadResults.layer], { local: true }))

export default { component: ResultsNotice, events: IslandEvents } satisfies IslandModule
