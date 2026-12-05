import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@maocode/design/css'
import { messagesWatch } from '@maocode/threads/contracts'
import { IslandEvents, type IslandModule, IslandParams } from '@maocode/web-plugin'
import { KernelClient } from '@maocode/web-plugin/client'
import { Effect, Schema, Stream } from 'effect'
import { chipDetail, chipText } from '../chip-text.ts'
import { Quote, usageQuote } from '../contracts.ts'

/**
 * The price tag in the composer row: `~42k tok · ~$0.31 · 6 % of claude-1`, read from `usage.quote` when the thread
 * opens, after every message lands and when the draft grows or shrinks by a step (the row hands its items `draftChars`
 * in steps of 1,000 characters, so a keystroke reads nothing). Its tooltip says what the estimate is made of and the
 * Best-of ×3 price. When the quote warns, the chip takes the warning colour and asks the composer to hold the first Send
 * (`IslandEvents.SendCautioned`): Send asks once, the next press sends.
 */

const bestOf = 3

/** Where the chip is drawn: the control row on a wide screen, the meter line under the card on a phone. */
type Seat = 'row' | 'meter'

export const Message = UiSchema.TaggedEnum({
  Loaded: { thread: Schema.String, quote: Quote, bestOf: Schema.NullOr(Quote) },
  Failed: {},
  Refreshed: {},
})

const Model = Schema.Struct({
  threadId: Schema.String,
  quote: Schema.NullOr(Quote),
  bestOf: Schema.NullOr(Quote),
  warned: Schema.String,
})

export class Load extends Command.Service<Load>()('price-tag/Load', { args: { multiplied: Schema.Boolean }, success: Message, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const params = yield* IslandParams
      const thread = params.threadId ?? ''
      const chars = Number(params.draftChars ?? '0') || 0
      return ({ multiplied }) =>
        Effect.all(
          [
            client.invoke(usageQuote, { thread, draftChars: chars }),
            multiplied ? client.invoke(usageQuote, { thread, draftChars: chars, fanout: bestOf }).pipe(Effect.orElseSucceed(() => null)) : Effect.succeed(null),
          ],
          { concurrency: 'unbounded' },
        ).pipe(
          Effect.map(([quote, multiplied]) => Message.Loaded({ thread, quote, bestOf: multiplied })),
          Effect.orElseSucceed(() => Message.Failed()),
        )
    }),
  )
}

const styles = {
  chip: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    height: '32px',
    maxWidth: 'min(280px, 40vw)',
    paddingInline: 1,
    borderRadius: 'md',
    color: 'fg-subtle',
    fontSize: 'sm',
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    cursor: 'default',
    outline: 'none',
    '&:focus-visible': { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'accent', outlineOffset: '1px' },
    '&[data-warn="true"]': { color: 'warning-ink', backgroundColor: 'warning-subtle' },
    phone: { height: '44px' },
    touch: { height: '44px' },
  }),
  row: css.class({ display: 'contents', phone: { display: 'none' } }),
  meter: css.class({
    display: 'none',
    phone: { display: 'flex', justifyContent: 'flex-end', paddingInline: 1, fontSize: 'xs', color: 'fg-subtle', fontVariantNumeric: 'tabular-nums' },
  }),
  meterWarn: css.class({ color: 'warning-ink' }),
}

const Def = Html.component({ name: 'PriceTag', model: Model, message: Message, events: IslandEvents })

const makePriceTag = (seat: Seat) =>
  Def.make({
    init: $ => $.set({ threadId: '', quote: null, bestOf: null, warned: '' }).run(Load.make({ multiplied: seat === 'row' })),
    subscriptions: ({ model }) => [
      model.threadId === ''
        ? false
        : Subscription.make('messages', model.threadId, (thread: string) =>
            Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(messagesWatch, { thread, tail: 1 })))).pipe(
              Stream.map(() => Message.Refreshed()),
              Stream.catchCause(() => Stream.empty),
            ),
          ),
    ],
    update: {
      Loaded: ($, { thread, quote, bestOf }) => {
        const warned = quote.warn ?? ''
        const next = $.evolve({ threadId: thread, quote, bestOf, warned })
        return warned === $.model.warned ? next : next.emit(IslandEvents.SendCautioned({ reason: warned === '' ? '' : `${chipText(quote)}. ${warned}` }))
      },
      Failed: $ => $,
      Refreshed: $ => $.run(Load.make({ multiplied: seat === 'row' })),
    },
    view: (h, model) => {
      const quote = model.quote
      if (quote === null) return h.span.attr('data-price-tag', 'none').attr('hidden', '')
      const text = chipText(quote)
      const warn = quote.warn !== null
      // A builder, not a parameter typed as the span builder: the dev server's source stamp rewrites each element chain it reads.
      const tag = () =>
        h.span
          .attr('data-price-tag', seat === 'row' ? '' : 'meter')
          .attr('data-warn', String(warn))
          .attr('data-cost-known', String(quote.costMicros !== null))
          .attr('role', 'status')
          .attr('aria-label', `Next turn: ${text}`)
          .attr('data-tip', chipDetail(quote, model.bestOf))
      if (seat === 'meter')
        return h.div.class(styles.meter).children(
          tag()
            .class(warn ? styles.meterWarn : '')
            .children(`Next ${text}`),
        )
      return h.span.class(styles.row).children(tag().attr('tabindex', '0').class(styles.chip).children(text))
    },
  })

/** The chip on Effect UI: its reads take this instance's thread (`local`), never a sibling island's. */
export const priceTag = (seat: Seat) => makePriceTag(seat).pipe(Component.provide([Load.layer], { local: true }))

export default { component: priceTag('row'), events: IslandEvents } satisfies IslandModule
