import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { KernelClient } from '@notrecode/web-plugin/client'
import { describeError } from '@notrecode/web-plugin/errors'
import { Effect, Schema } from 'effect'
import { workspacesCreate, workspacesRemove, workspacesStatus } from '../contracts.ts'

/**
 * One notice for a thread whose own workspace folder is gone (owner 2026-12-14: a cleanup deleted it, then Files opened
 * a path that did not exist, the jj panel said to `git init`, Review failed and the header read "Changes unavailable").
 * The state is read once here, from `workspaces.status`'s `WorkspaceMissingDirectory`, and each fix is one press:
 * recreate the workspace from its project, or forget it so the thread works in the project folder itself.
 */

export const Message = UiSchema.TaggedEnum({
  Checked: { missing: Schema.NullOr(Schema.String) },
  PressedRecreate: {},
  PressedProject: {},
  Fixed: {},
  Failed: { message: Schema.String },
})

/** The missing folder, or `null`: a thread with a working folder, or none of its own, draws nothing. */
export class Check extends Command.Service<Check>()('missing-workspace/Check', { args: {}, success: Message, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const threadId = (yield* IslandParams).threadId ?? ''

      return () =>
        threadId === ''
          ? Effect.succeed(Message.Checked({ missing: null }))
          : client.invoke(workspacesStatus, { thread: threadId }).pipe(
              Effect.as(Message.Checked({ missing: null })),
              Effect.catchTag('WorkspaceMissingDirectory', error => Effect.succeed(Message.Checked({ missing: error.path }))),
              Effect.orElseSucceed(() => Message.Checked({ missing: null })),
            )
    }),
  )
}

/** Forgets the gone workspace, then (`recreate`) starts a new one from the thread's project at its base. */
export class Repair extends Command.Service<Repair>()('missing-workspace/Repair', { args: { recreate: Schema.Boolean }, success: Message }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const threadId = (yield* IslandParams).threadId ?? ''

      return ({ recreate }) =>
        client.invoke(workspacesRemove, { thread: threadId, confirm: true, force: true }).pipe(
          Effect.andThen(recreate ? client.invoke(workspacesCreate, { thread: threadId }) : Effect.void),
          Effect.as(Message.Fixed()),
          Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
        )
    }),
  )
}

const Model = Schema.Struct({ missing: Schema.NullOr(Schema.String), busy: Schema.Boolean, error: Schema.String })

const styles = {
  notice: css.class({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 2,
    marginBlock: 2,
    paddingInline: 3,
    paddingBlock: 2,
    borderRadius: 'md',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    backgroundColor: 'warning-subtle',
    color: 'warning-ink',
    fontSize: 'sm',
  }),
  text: css.class({ flex: '1 1 18rem', minWidth: 0, overflowWrap: 'anywhere' }),
  error: css.class({ flexBasis: '100%', color: 'danger' }),
}

const Def = Html.component({ name: 'MissingWorkspace', model: Model, message: Message, events: IslandEvents })

export const MissingWorkspaceNoDeps = Def.make({
  init: $ => $.set({ missing: null, busy: false, error: '' }).run(Check.make()),
  update: {
    Checked: ($, { missing }) => $.evolve({ missing, busy: false }),
    PressedRecreate: $ => $.evolve({ busy: true, error: '' }).run(Repair.make({ recreate: true })),
    PressedProject: $ => $.evolve({ busy: true, error: '' }).run(Repair.make({ recreate: false })),
    Fixed: $ => $.evolve({ missing: null, busy: false }).run(Check.make()),
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }),
  },
  view: (h, model) =>
    model.missing === null
      ? h.span.attr('data-missing-workspace', 'none').attr('hidden', '')
      : h.div
          .class(styles.notice)
          .attr('role', 'alert')
          .attr('data-missing-workspace', 'shown')
          .children(
            h.span
              .class(styles.text)
              .children(`This thread's workspace folder is gone (${model.missing}): its files, changes and history are out of reach until it has one.`),
            h.button
              .attr('type', 'button')
              .attr('data-missing-workspace', 'recreate')
              .attr('disabled', model.busy ? '' : undefined)
              .attr('aria-busy', model.busy ? 'true' : 'false')
              .class(buttonClasses.primarySm)
              .on('click', Message.PressedRecreate())
              .children('Recreate workspace'),
            h.button
              .attr('type', 'button')
              .attr('data-missing-workspace', 'project')
              .attr('disabled', model.busy ? '' : undefined)
              .class(buttonClasses.ghostSm)
              .on('click', Message.PressedProject())
              .children('Use the project folder'),
            model.error !== '' && h.span.class(styles.error).attr('data-missing-workspace', 'error').children(model.error),
          ),
})

export const MissingWorkspace = MissingWorkspaceNoDeps.pipe(Component.provide([Check.layer, Repair.layer], { local: true }))

export default { component: MissingWorkspace, events: IslandEvents } satisfies IslandModule
