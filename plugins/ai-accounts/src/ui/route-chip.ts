import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { messagesWatch, threadsModel } from '@maocode/threads/contracts'
import { IslandEvents, type IslandModule, IslandParams } from '@maocode/web-plugin'
import { KernelClient } from '@maocode/web-plugin/client'
import { headerChip } from '@maocode/web-plugin/header-chip'
import { providerIcon } from '@maocode/web-plugin/provider-icon'
import { css } from '@maocode/design/css'
import { Effect, Schema, Stream } from 'effect'
import { accountsList, accountsThread } from '../contracts.ts'

/**
 * The thread header names the account and the model the thread runs on (owner round 8): the model `threads.model` says
 * the last answer ran on, and the account `accounts.thread` says its turns were last routed to. Nothing before the first
 * answer. It reads again when an answer lands, never on a timer.
 */

const Route = Schema.Struct({
  model: Schema.String,
  provider: Schema.String,
  effort: Schema.NullOr(Schema.String),
  account: Schema.NullOr(Schema.String),
  /** The routed account's id: a press opens the AI accounts panel on it (owner round 9). */
  accountId: Schema.NullOr(Schema.String),
})

export const Message = UiSchema.TaggedEnum({ Loaded: { thread: Schema.String, route: Schema.NullOr(Route) }, Refreshed: {}, Pressed: {} })

export class Load extends Command.Service<Load>()('ai-accounts-route/Load', { args: {}, success: Message, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const thread = (yield* IslandParams).threadId ?? ''
      return () =>
        thread === ''
          ? Effect.succeed(Message.Loaded({ thread, route: null }))
          : Effect.all([
              client.invoke(threadsModel, { thread }),
              // The account is a nicety: an installation without routing still names the model.
              client.invoke(accountsThread, { thread }).pipe(Effect.orElseSucceed(() => ({ accounts: [] }))),
              client.invoke(accountsList, {}).pipe(Effect.orElseSucceed(() => [])),
            ]).pipe(
              Effect.map(([model, routed, accounts]) => {
                const current = model.current
                if (current === null) return Message.Loaded({ thread, route: null })
                // The routed account that serves this model's provider; else the one the thread was last routed to.
                const views = routed.accounts.flatMap(entry => accounts.filter(view => view.account.id === entry.account))
                const chosen = (views.find(view => view.account.provider === current.provider) ?? views[0])?.account ?? null
                return Message.Loaded({
                  thread,
                  route: {
                    model: current.model,
                    provider: current.provider,
                    effort: current.effort,
                    account: chosen?.displayName ?? null,
                    accountId: chosen?.id ?? null,
                  },
                })
              }),
              Effect.orElseSucceed(() => Message.Loaded({ thread, route: null })),
            )
    }),
  )
}

/** A phone names the model in the composer's own chip: the header's narrow row keeps the title. */
const wideOnly = css.class({ display: 'contents', phone: { display: 'none' } })

const Model = Schema.Struct({ thread: Schema.String, route: Schema.NullOr(Route) })

const Def = Html.component({ name: 'RouteChip', model: Model, message: Message, events: IslandEvents })

/** `anthropic/claude-opus-5-5` → `claude-opus-5-5`: the provider is the mark before it. */
const shortModel = (model: string) => model.slice(model.indexOf('/') + 1)

export const RouteChipNoDeps = Def.make({
  init: $ => $.set({ thread: '', route: null }).run(Load.make()),
  subscriptions: ({ model }) => [
    model.thread === ''
      ? false
      : Subscription.make('answers', model.thread, (threadId: string) =>
          Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(messagesWatch, { thread: threadId, tail: 1 })))).pipe(
            Stream.filter(event => event._tag === 'Delta' && event.message.author.kind !== 'human'),
            Stream.map(() => Message.Refreshed()),
            Stream.catchCause(() => Stream.empty),
          ),
        ),
  ],
  update: {
    Loaded: ($, { thread, route }) => $.set({ thread, route }),
    Refreshed: $ => $.run(Load.make()),
    // The AI accounts panel on the routed account; without one it opens on its first account.
    Pressed: $ => {
      const account = $.model.route?.accountId ?? null
      return $.emit(IslandEvents.OpenPanel({ kind: 'ai-accounts', params: account === null ? {} : { account } }))
    },
  },
  view: (h, model) => {
    const route = model.route
    if (route === null) return h.span.attr('data-route-chip', 'none').attr('hidden', '')
    const words = [route.account, shortModel(route.model)].filter(word => word !== null).join(' · ')
    const effort = route.effort === null ? '' : ` · ${route.effort} effort`
    return h.span.class(wideOnly).children(
      h.button
        .attr('type', 'button')
        .attr('data-route-chip', route.model)
        .attr('data-route-account', route.accountId ?? '')
        .attr('aria-label', `Runs on ${route.model}${route.account === null ? '' : ` with ${route.account}`}${effort}`)
        .attr('data-tip', `${route.model}${effort}${route.account === null ? '' : ` · account ${route.account}`}`)
        .attr('data-tip-side', 'bottom')
        .class(headerChip.chip)
        .on('click', Message.Pressed())
        .children(providerIcon(h, { agent: '', provider: route.provider, model: route.model }), h.span.children(words)),
    )
  },
})

/** The chip on Effect UI: its reads take this instance's thread (`local`), never a sibling island's. */
export const RouteChip = RouteChipNoDeps.pipe(Component.provide([Load.layer], { local: true }))

export default { component: RouteChip, events: IslandEvents } satisfies IslandModule
