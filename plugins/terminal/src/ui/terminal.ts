import { Command, Component, Mount, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { annotationsAdd } from '@maocode/annotations/contracts'
import { css } from '@maocode/design/css'
import { IslandEvents, IslandInstance, type IslandModule, IslandParams } from '@maocode/web-plugin'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { KernelClient } from '@maocode/web-plugin/client'
import { describeError } from '@maocode/web-plugin/errors'
import { FocusedThread } from '@maocode/web-plugin/focused-thread'
import { Effect, Layer, Option, Queue, Schema, Stream } from 'effect'
import { terminalFollow, terminalInput, terminalOpen, terminalResize } from '../contracts.ts'
import { excerptLabel } from './excerpt.ts'

/**
 * The terminal panel (DSH's terminal drawer, VS Code's integrated terminal): a login shell for one thread, drawn by
 * xterm.js, which loads only once this panel mounts. The shell belongs to the processes supervisor, so a reload finds it
 * again by this panel's id and replays its screen. Selecting output offers Add to chat (⌘⇧E / Ctrl+Shift+E), which
 * quotes it into the thread's next message as an annotation, as dshfiles' sidebar terminal does.
 */

export const TerminalMessage = UiSchema.TaggedEnum({
  Opened: { name: Schema.String, thread: Schema.String },
  Failed: { message: Schema.String },
  Selected: { text: Schema.String, label: Schema.String },
  RequestedSend: {},
  Sent: { label: Schema.String },
  SendFailed: { message: Schema.String },
  Ended: { status: Schema.String },
  ClickedReopen: {},
})
type TerminalMessage = typeof TerminalMessage.Type

const TerminalModel = Schema.Struct({
  name: Schema.String,
  thread: Schema.String,
  error: Schema.String,
  ended: Schema.String,
  selection: Schema.String,
  label: Schema.String,
  notice: Schema.String,
  /** Bumped by Reopen, so the mount starts again on the same shell name. */
  run: Schema.Int,
})
type TerminalModel = typeof TerminalModel.Type

/** The first size a shell gets before the panel measures itself; the mount resizes it right after. */
const initialSize = { cols: 80, rows: 24 }

/** Opens (or finds again) this panel's shell: the panel id names it, so a reload reaches the same process. */
export class OpenTerminal extends Command.Service<OpenTerminal>()('terminal-island/OpenTerminal', {
  args: {},
  success: TerminalMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const params = yield* IslandParams
      const focused = yield* FocusedThread
      const instance = yield* Effect.serviceOption(IslandInstance)
      return () =>
        Effect.gen(function* () {
          const thread = params.thread ?? focused.current()
          const request = { size: initialSize, ...Option.match(instance, { onNone: () => ({}), onSome: panel => ({ key: panel.id }) }) }
          const opened = yield* client.invoke(terminalOpen, thread === '' ? request : { ...request, thread })
          return TerminalMessage.Opened({ name: opened.name, thread: opened.thread ?? '' })
        }).pipe(Effect.catch(error => Effect.succeed(TerminalMessage.Failed({ message: describeError(error) }))))
    }),
  )
}

/** Quotes the selection into the thread's next message: an annotation draft, the chip the composer shows. */
export class SendSelection extends Command.Service<SendSelection>()('terminal-island/SendSelection', {
  args: { thread: Schema.String, text: Schema.String, label: Schema.String },
  success: TerminalMessage,
  mode: 'queue',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ thread, text, label }) =>
        client.invoke(annotationsAdd, { threadId: thread, text, comment: '', messageId: '' }).pipe(
          Effect.as(TerminalMessage.Sent({ label })),
          Effect.catch(error => Effect.succeed(TerminalMessage.SendFailed({ message: describeError(error) }))),
        )
    }),
  )
}

/**
 * Attaches xterm to the panel's host node for as long as it lives: keys go to `terminal.input` in order (a burst is one
 * call), sizes to `terminal.resize`, and `terminal.follow` writes the screen. What the person selects and asks to send
 * comes back as messages.
 */
const AttachTerminal = Mount.makeStream('TerminalAttach', { args: { name: Schema.String, run: Schema.Int } }, (node: HTMLElement, { name }) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const messages = yield* Queue.unbounded<TerminalMessage>()
      const keys = yield* Queue.unbounded<string>()
      const sizes = yield* Queue.sliding<{ readonly cols: number; readonly rows: number }>(1)
      const view = yield* Effect.promise(() => import('./xterm-view.ts'))
      const attached = yield* Effect.acquireRelease(
        Effect.sync(() =>
          view.attach(node, {
            onData: data => Queue.offerUnsafe(keys, data),
            onResize: size => Queue.offerUnsafe(sizes, size),
            onSelection: excerpt => {
              Queue.offerUnsafe(messages, TerminalMessage.Selected({ text: excerpt?.text ?? '', label: excerpt === undefined ? '' : excerptLabel(excerpt) }))
            },
            onSendSelection: () => Queue.offerUnsafe(messages, TerminalMessage.RequestedSend()),
          }),
        ),
        terminal => Effect.sync(() => terminal.dispose()),
      )
      const typing = Effect.forever(
        Effect.gen(function* () {
          const burst = yield* Queue.takeAll(keys)
          yield* client.invoke(terminalInput, { name, data: burst.join('') }).pipe(Effect.ignore)
        }),
      )
      const sizing = Effect.forever(Effect.flatMap(Queue.take(sizes), size => client.invoke(terminalResize, { name, size }).pipe(Effect.ignore)))
      const screen = client.stream(terminalFollow, { name }).pipe(
        Stream.runForEach(event =>
          event._tag === 'Output' ? Effect.sync(() => attached.write(event.text)) : Queue.offer(messages, TerminalMessage.Ended({ status: event.status })),
        ),
        Effect.catch(error => Queue.offer(messages, TerminalMessage.Failed({ message: describeError(error) }))),
      )
      yield* Effect.forkScoped(typing)
      yield* Effect.forkScoped(sizing)
      yield* Effect.forkScoped(screen)
      yield* Queue.offer(sizes, attached.size())
      attached.focus()
      return Stream.fromQueue(messages)
    }),
  ),
)

const styles = {
  root: css.class({
    position: 'relative',
    display: 'flex',
    flexDirection: 'column',
    width: '100%',
    height: '100%',
    minHeight: 0,
    backgroundColor: 'bg',
    color: 'fg',
  }),
  screen: css.class({ flex: '1 1 0px', minHeight: 0, minWidth: 0, paddingInline: 2, paddingTop: 1, backgroundColor: 'bg', color: 'fg' }),
  bar: css.class({
    position: 'absolute',
    right: '12px',
    top: '8px',
    zIndex: 2,
    display: 'flex',
    alignItems: 'center',
    gap: 2,
  }),
  status: css.class({
    paddingInline: 3,
    paddingBlock: 2,
    fontSize: 'sm',
    color: 'fg-muted',
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'border',
  }),
}

const TerminalDef = Html.component({ name: 'Terminal', model: TerminalModel, message: TerminalMessage, events: IslandEvents })

export const TerminalNoDeps = TerminalDef.make({
  init: $ => $.set({ name: '', thread: '', error: '', ended: '', selection: '', label: '', notice: '', run: 0 }).run(OpenTerminal.make()),
  update: {
    Opened: ($, { name, thread }) => $.evolve({ name, thread, error: '', ended: '' }),
    Failed: ($, { message }) => $.evolve({ error: message }),
    Selected: ($, { text, label }) => (text === '' ? $.evolve({ selection: text, label }) : $.evolve({ selection: text, label, notice: '' })),
    RequestedSend: $ =>
      $.model.selection === '' || $.model.thread === ''
        ? $.evolve({ notice: $.model.thread === '' ? 'This terminal belongs to no thread.' : 'Select some output first.' })
        : $.run(SendSelection.make({ thread: $.model.thread, text: $.model.selection, label: $.model.label })),
    Sent: ($, { label }) => $.evolve({ notice: `${label} added to the message.` }),
    SendFailed: ($, { message }) => $.evolve({ notice: message }),
    Ended: ($, { status }) => $.evolve({ ended: status }),
    ClickedReopen: $ => $.evolve({ ended: '', run: $.model.run + 1 }).run(OpenTerminal.make()),
  },
  view: (h, model) =>
    h.section
      .attr('data-terminal', model.name)
      .attr('aria-label', 'Terminal')
      .class(styles.root)
      .children(
        model.error === '' ? null : h.p.attr('role', 'alert').attr('data-terminal-error', '').class(styles.status).children(model.error),
        model.name === ''
          ? h.div.class(styles.screen).attr('aria-busy', 'true')
          : h.div
              .key(`${model.name}#${String(model.run)}`)
              .class(styles.screen)
              .attr('data-terminal-screen', model.name)
              .onMount(AttachTerminal({ name: model.name, run: model.run }).pipe(Mount.map(message => message))),
        model.selection === ''
          ? null
          : h.div
              .class(styles.bar)
              .children(
                h.button
                  .attr('type', 'button')
                  .attr('data-terminal-send', '')
                  .class(buttonClasses.secondarySm)
                  .attr('data-tip', 'Add to chat (⌘⇧E)')
                  .on('click', TerminalMessage.RequestedSend())
                  .children(`Add ${model.label} to chat`),
              ),
        model.ended === ''
          ? model.notice === ''
            ? null
            : h.p.attr('role', 'status').attr('data-terminal-notice', '').class(styles.status).children(model.notice)
          : h.p
              .attr('role', 'status')
              .attr('data-terminal-ended', model.ended)
              .class(styles.status)
              .children(
                'The shell ended. ',
                h.button
                  .attr('type', 'button')
                  .attr('data-terminal-reopen', '')
                  .class(buttonClasses.ghostSm)
                  .on('click', TerminalMessage.ClickedReopen())
                  .children('Open a new shell'),
              ),
      ),
})

export const TerminalPanel = TerminalNoDeps.pipe(
  Component.provide([OpenTerminal.layer.pipe(Layer.provide(FocusedThread.layer)), SendSelection.layer], { local: true }),
)

export default { component: TerminalPanel, events: IslandEvents } satisfies IslandModule
