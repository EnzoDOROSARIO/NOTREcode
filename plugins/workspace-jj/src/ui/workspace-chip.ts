import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Menu } from '@effect/ui-kit'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@maocode/web-plugin'
import { headerChip } from '@maocode/web-plugin/header-chip'
import { KernelClient } from '@maocode/web-plugin/client'
import { messagesWatch } from '@maocode/threads/contracts'
import { Effect, Schema, Stream } from 'effect'
import { workspacesStatus } from '../contracts.ts'

/**
 * DSH's workspace chip in the main view's top bar (owner round 4, r4-img8): where the focused thread works, as
 * "Own workspace · 4 to land ⌄" (owner round 5, r5-img6: the revisions with changes above the base). Its menu names the workspace and how far it is from its base, and opens the Version control panel
 * on it. A thread with no workspace of its own (it works in the project) shows nothing: the meter line under the
 * composer says so.
 */

const Where = Schema.Struct({ name: Schema.String, base: Schema.String, ahead: Schema.Number, vcs: Schema.String })
type Where = typeof Where.Type

export const Message = UiSchema.TaggedEnum({
  Refreshed: {},
  Loaded: { thread: Schema.String, where: Schema.NullOr(Where) },
  Toggled: { open: Schema.Boolean },
  Picked: { value: Schema.String },
})

/** The thread's workspace, or `null` when it has none (`workspaces.status` refuses a thread without one). */
export class Load extends Command.Service<Load>()('workspace-chip/Load', { args: {}, success: Message, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const threadId = (yield* IslandParams).threadId ?? ''
      return () =>
        threadId === ''
          ? Effect.succeed(Message.Loaded({ thread: '', where: null }))
          : client.invoke(workspacesStatus, { thread: threadId }).pipe(
              Effect.map(status =>
                Message.Loaded({
                  thread: threadId,
                  where: {
                    name: status.workspace.name,
                    base: status.workspace.base,
                    ahead: status.revisions.filter(revision => !revision.empty).length,
                    vcs: status.workspace.vcs,
                  },
                }),
              ),
              Effect.orElseSucceed(() => Message.Loaded({ thread: threadId, where: null })),
            )
    }),
  )
}

/** DSH's workspace mark: a folder with a branch. */
const workspaceIcon = css.class({
  maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M9 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v5'/%3E%3Ccircle cx='13' cy='12' r='2'/%3E%3Cpath d='M18 19c-2.8 0-5-2.2-5-5v8'/%3E%3Ccircle cx='20' cy='19' r='2'/%3E%3C/svg%3E")`,
})

const Model = Schema.Struct({ thread: Schema.String, where: Schema.NullOr(Where), loaded: Schema.Boolean, open: Schema.Boolean })

const Def = Html.component({ name: 'WorkspaceChip', model: Model, message: Message, events: IslandEvents })

export const WorkspaceChipNoDeps = Def.make({
  init: $ => $.set({ thread: '', where: null, loaded: false, open: false }).run(Load.make()),
  // Lead decision (2026-12-03): re-read when an answer lands in the thread (a turn wrote it), never on a timer.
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
    Refreshed: $ => $.run(Load.make()),
    Loaded: ($, { thread, where }) => $.evolve({ thread, where, loaded: true }),
    Toggled: ($, { open }) => $.evolve({ open }),
    Picked: ($, { value }) => {
      const closed = $.evolve({ open: false })
      // The Version control panel on this thread's workspace: the shell opens it, beside the thread.
      return value === 'history' ? closed.emit(IslandEvents.OpenPanel({ kind: 'vcs-history', params: { threadId: $.model.thread } })) : closed
    },
  },
  view: (h, model) => {
    const where = model.where
    if (where === null) return h.span.attr('data-workspace-chip', model.loaded ? 'none' : 'loading')
    const distance = where.ahead === 0 ? `on ${where.base}` : `${where.ahead} ahead of ${where.base}`
    return Menu(h, {
      key: 'workspace-menu',
      props: { open: model.open, id: 'workspace-menu', items: [{ value: 'history', label: 'Open VCS graph' }], side: 'bottom', align: 'end' },
      onEmit: {
        Picked: ({ value }) => Message.Picked({ value }),
        Highlighted: () => undefined,
        RequestedQuery: () => undefined,
        Settled: () => undefined,
        RequestedOpen: () => Message.Toggled({ open: true }),
        RequestedClose: () => Message.Toggled({ open: false }),
      },
      view: menu =>
        h.span.children(
          menu
            .trigger({ element: h.button })
            .attr('type', 'button')
            .attr('id', 'workspace-chip')
            .attr('data-workspace-chip', where.name)
            .attr('aria-label', `Own workspace ${where.name}, ${distance}`)
            .attr('data-tip', `${where.name} · ${distance}`)
            .attr('data-tip-side', 'bottom')
            .class(headerChip.outlined)
            .children(
              h.span.class(headerChip.icon, workspaceIcon).attr('aria-hidden', 'true'),
              h.span.class(headerChip.strong).children('Own workspace'),
              // DSH's "4 to land": the revisions with changes above the base, what landing the workspace would bring.
              where.ahead === 0 ? null : h.span.attr('data-to-land', String(where.ahead)).children(`${where.ahead} to land`),
              h.span.class(headerChip.chevron).attr('aria-hidden', 'true'),
            ),
          menu
            .positioner(h.div.class(headerChip.positioner))
            .children(
              menu
                .popup(h.div.class(headerChip.popup))
                .children(
                  h.div
                    .class(headerChip.head)
                    .children(h.span.class(headerChip.title).children(where.name), h.span.class(headerChip.muted).children(`${where.vcs} · ${distance}`)),
                  h.div.class(headerChip.separator),
                  menu.item({ element: h.div, value: 'history' }).class(headerChip.entry).attr('data-workspace-action', 'history').children('Open VCS graph'),
                ),
            ),
        ),
    })
  },
})

/** The chip on Effect UI: its read takes this instance's thread (`local`), never a sibling island's. */
export const WorkspaceChip = WorkspaceChipNoDeps.pipe(Component.provide([Load.layer], { local: true }))

export default { component: WorkspaceChip, events: IslandEvents } satisfies IslandModule
