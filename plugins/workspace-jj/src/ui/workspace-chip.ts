import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Menu } from '@effect/ui-kit'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@maocode/web-plugin'
import { KernelClient } from '@maocode/web-plugin/client'
import { Effect, Schema } from 'effect'
import { workspacesStatus } from '../contracts.ts'

/**
 * DSH's workspace chip in the main view's top bar (owner round 4, r4-img8): where the focused thread works, as
 * "Own workspace ⌄". Its menu names the workspace and how far it is from its base, and opens the Version control panel
 * on it. A thread with no workspace of its own (it works in the project) shows nothing: the meter line under the
 * composer says so.
 */

const Where = Schema.Struct({ name: Schema.String, base: Schema.String, ahead: Schema.Number, vcs: Schema.String })
type Where = typeof Where.Type

export const Message = UiSchema.TaggedEnum({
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

const styles = {
  chip: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.5,
    height: '28px',
    paddingInline: 1,
    border: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    whiteSpace: 'nowrap',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    '&[aria-expanded="true"]': { backgroundColor: 'bg-active', color: 'fg' },
    touch: { minHeight: '44px' },
  }),
  positioner: css.class({ margin: 0, padding: 0, border: 0, backgroundColor: 'transparent', overflow: 'visible', outline: 'none' }),
  popup: css.class({
    display: 'flex',
    flexDirection: 'column',
    minWidth: '240px',
    padding: 0.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    color: 'fg',
    boxShadow: 'popover',
    outline: 'none',
  }),
  head: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, paddingInline: 1.25, paddingBlock: 0.75, fontSize: 'sm' }),
  name: css.class({ fontWeight: 'medium', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  muted: css.class({ color: 'fg-muted' }),
  separator: css.class({ height: '1px', marginBlock: 0.5, backgroundColor: 'border' }),
  entry: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    minHeight: '32px',
    paddingInline: 1.25,
    borderRadius: 'md',
    fontSize: 'sm',
    cursor: 'pointer',
    outline: 'none',
    '&[data-highlighted]': { backgroundColor: 'bg-hover' },
    touch: { minHeight: '44px' },
  }),
}

const Model = Schema.Struct({ thread: Schema.String, where: Schema.NullOr(Where), loaded: Schema.Boolean, open: Schema.Boolean })

const Def = Html.component({ name: 'WorkspaceChip', model: Model, message: Message, events: IslandEvents })

export const WorkspaceChipNoDeps = Def.make({
  init: $ => $.set({ thread: '', where: null, loaded: false, open: false }).run(Load.make()),
  update: {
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
      props: { open: model.open, id: 'workspace-menu', items: [{ value: 'history', label: 'Open history' }], side: 'bottom', align: 'end' },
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
            .class(styles.chip)
            .children('Own workspace', h.span.attr('aria-hidden', 'true').children('⌄')),
          menu
            .positioner(h.div.class(styles.positioner))
            .children(
              menu
                .popup(h.div.class(styles.popup))
                .children(
                  h.div
                    .class(styles.head)
                    .children(h.span.class(styles.name).children(where.name), h.span.class(styles.muted).children(`${where.vcs} · ${distance}`)),
                  h.div.class(styles.separator),
                  menu.item({ element: h.div, value: 'history' }).class(styles.entry).attr('data-workspace-action', 'history').children('Open history'),
                ),
            ),
        ),
    })
  },
})

/** The chip on Effect UI: its read takes this instance's thread (`local`), never a sibling island's. */
export const WorkspaceChip = WorkspaceChipNoDeps.pipe(Component.provide([Load.layer], { local: true }))

export default { component: WorkspaceChip, events: IslandEvents } satisfies IslandModule
