import { Effect, Option, Schema } from 'effect'
import { Command, type Update } from 'foldkit'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
import { Button } from 'foldkit-mixins-ui'
import { classes, inlineError, phoneTargets, truncate } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { icon } from '../icons.ts'
import { KernelClient } from '../kernel-client.ts'
import { ButtonStyles } from '../ui/button.ts'
import { scopedId } from '../id-scope.ts'

const Wake = Schema.Struct({ id: Schema.String, summary: Schema.String })

const Model = Schema.Struct({
  open: Schema.Boolean,
  /** The thread the menu was opened for; its wakes are what the list shows. */
  threadId: Schema.String,
  wakes: Schema.Array(Wake),
  pr: Schema.String,
  busy: Schema.Boolean,
  error: Schema.String,
})
type Model = typeof Model.Type

/** The three sources this menu offers; the contract's wider `WakeSource` accepts them. */
const WakeOn = Schema.Literals(['timer', 'run', 'pr'])
const Choice = Schema.Struct({ on: WakeOn, target: Schema.String, event: Schema.optionalKey(Schema.String) })
type Choice = typeof Choice.Type

const Message = defineMessageUnion({
  Toggled: { threadId: Schema.String },
  /** The palette's "Wake me when…": opens the menu, never closes it. */
  Opened: { threadId: Schema.String },
  Closed: {},
  Listed: { wakes: Schema.Array(Wake) },
  Chose: { choice: Choice },
  TypedPr: { value: Schema.String },
  Cancelled: { id: Schema.String },
  Failed: { message: Schema.String },
})
type Message = typeof Message.Type

/** The wake contract loads with the first call, not with the page (plans/17 WB7): the header draws its button before any wake exists. */
const wakeContract = Effect.promise(() => import('@maocode/triggers/contracts'))

const listWakes = (threadId: string) =>
  wakeContract.pipe(
    Effect.flatMap(({ triggersList }) => KernelClient.use(client => client.invoke(triggersList, { threadId, enabled: true }))),
    Effect.map(triggers => Message.Listed({ wakes: triggers.map(trigger => ({ id: trigger.id, summary: trigger.summary })) })),
    Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
  )

const List = Command.define('ListWakes', {
  args: { threadId: Schema.String },
  messages: [Message.Listed, Message.Failed],
  execute: ({ threadId }: { readonly threadId: string }) => listWakes(threadId),
})

const Create = Command.define('CreateWake', {
  args: { threadId: Schema.String, choice: Choice },
  messages: [Message.Listed, Message.Failed],
  execute: ({ threadId, choice }: { readonly threadId: string; readonly choice: Choice }) =>
    wakeContract.pipe(
      Effect.flatMap(({ wakeMe }) => KernelClient.use(client => client.invoke(wakeMe, { threadId, ...choice }))),
      Effect.andThen(listWakes(threadId)),
      Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
    ),
})

const Cancel = Command.define('CancelWake', {
  args: { threadId: Schema.String, id: Schema.String },
  messages: [Message.Listed, Message.Failed],
  execute: ({ threadId, id }: { readonly threadId: string; readonly id: string }) =>
    wakeContract.pipe(
      Effect.flatMap(({ triggersDisable }) => KernelClient.use(client => client.invoke(triggersDisable, { id }))),
      Effect.andThen(listWakes(threadId)),
      Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
    ),
})

const update = (model: Model, message: Message) =>
  Message.match<Update.Return<Model, Message, KernelClient>>(message, {
    Toggled: ({ threadId }) =>
      model.open
        ? { model: { ...model, open: false } }
        : { model: { ...model, open: true, threadId, wakes: [], busy: true, error: '' }, commands: [List({ threadId })] },
    Opened: ({ threadId }) =>
      model.open ? { model } : { model: { ...model, open: true, threadId, wakes: [], busy: true, error: '' }, commands: [List({ threadId })] },
    Closed: () => ({ model: { ...model, open: false } }),
    Listed: ({ wakes }) => ({ model: { ...model, wakes, busy: false, error: '' } }),
    Chose: ({ choice }) =>
      model.busy || model.threadId === ''
        ? { model }
        : { model: { ...model, busy: true, error: '', pr: choice.on === 'pr' ? '' : model.pr }, commands: [Create({ threadId: model.threadId, choice })] },
    TypedPr: ({ value }) => ({ model: { ...model, pr: value } }),
    Cancelled: ({ id }) => (model.busy ? { model } : { model: { ...model, busy: true }, commands: [Cancel({ threadId: model.threadId, id })] }),
    Failed: ({ message: error }) => ({ model: { ...model, busy: false, error } }),
  })

const IconStyle = ButtonStyles.icon
const OptionStyle = ButtonStyles.ghostSm
const CancelStyle = ButtonStyles.ghostSm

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

interface Inputs {
  /** The open thread; the menu only shows once a thread exists. */
  readonly threadId: string
  /** The run the header shows, so "when this run finishes" can name it. */
  readonly runId: string
  readonly runActive: boolean
}

const view = defineView<Model, Message, Inputs>((model, inputs, h) => {
  if (inputs.threadId === '') return h.span([], [])
  const option = (id: string, label: string, choice: Choice) =>
    Button.view(
      {
        label,
        style: OptionStyle,
        disabled: model.busy,
        onClick: Message.Chose({ choice }),
        attributes: { button: [h.Id(scopedId(id)), h.Class(styles.option), h.Role('menuitem')] },
      },
      h,
    )
  const prTarget = model.pr.trim()
  const panel = h.div(
    [
      h.Id(scopedId('wake-menu')),
      h.Class(classes(styles.panel, phoneTargets)),
      h.Role('menu'),
      h.AriaLabel('Wake me when…'),
      h.OnKeyDownPreventDefault(key => (key === 'Escape' ? Option.some(Message.Closed()) : Option.none())),
    ],
    [
      h.p([h.Class(styles.heading)], ['Wake me when…']),
      option('wake-30m', 'In 30 minutes', { on: 'timer', target: '30m' }),
      option('wake-2h', 'In 2 hours', { on: 'timer', target: '2h' }),
      ...(inputs.runId === '' || !inputs.runActive ? [] : [option('wake-run', 'This run finishes', { on: 'run', target: inputs.runId })]),
      h.div(
        [h.Class(styles.pr)],
        [
          h.input([
            h.Type('text'),
            h.Id(scopedId('wake-pr')),
            h.Class(styles.field),
            h.AriaLabel('Pull request, owner/repo#number'),
            h.Placeholder('owner/repo#12'),
            h.Value(model.pr),
            h.OnInput(value => Message.TypedPr({ value })),
          ]),
          Button.view(
            {
              label: 'PR merged',
              style: OptionStyle,
              disabled: model.busy || !/^[\w.-]+\/[\w.-]+#\d+$/.test(prTarget),
              onClick: Message.Chose({ choice: { on: 'pr', target: prTarget, event: 'merged' } }),
              attributes: { button: [h.Id(scopedId('wake-pr-merged'))] },
            },
            h,
          ),
        ],
      ),
      ...(model.wakes.length === 0
        ? []
        : [
            h.ul(
              [h.Id(scopedId('wake-list')), h.Class(styles.wakes), h.AriaLabel('Scheduled wakes')],
              model.wakes.map(wake =>
                h.li(
                  [h.Class(styles.wake), h.DataAttribute('trigger', wake.id)],
                  [
                    h.span([h.Class(classes(styles.summary, truncate)), h.Title(wake.summary)], [wake.summary]),
                    Button.view(
                      {
                        label: 'Cancel',
                        icon: icon('close', h, 'xs'),
                        style: CancelStyle,
                        disabled: model.busy,
                        onClick: Message.Cancelled({ id: wake.id }),
                        attributes: { button: [h.Title(`Cancel: ${wake.summary}`)] },
                      },
                      h,
                    ),
                  ],
                ),
              ),
            ),
          ]),
      ...(model.error === '' ? [] : [h.p([h.Id(scopedId('wake-error')), h.Class(inlineError), h.Role('alert')], [model.error])]),
    ],
  )
  return h.div(
    [h.Class(styles.anchor)],
    [
      Button.view(
        {
          label: 'Wake me when…',
          icon: icon('clock', h),
          style: IconStyle,
          onClick: Message.Toggled({ threadId: inputs.threadId }),
          attributes: {
            button: [
              h.Id(scopedId('wake-button')),
              h.Class(styles.button),
              h.AriaExpanded(model.open),
              h.AriaHasPopup('menu'),
              h.AriaControls(scopedId('wake-menu')),
              h.DataAttribute('count', String(model.wakes.length)),
            ],
          },
        },
        h,
      ),
      ...(model.open ? [panel] : []),
    ],
  )
})

/** "Wake me when…" on the thread header: schedule (`wake.me`), list and cancel the thread's wake-ups. */
export const WakeMenu = Bundle.make('WakeMenu', {
  Model,
  Message,
  init: () => ({ model: wakeMenuInitial }),
  update,
  view,
})

export const wakeMenuInitial: Model = { open: false, threadId: '', wakes: [], pr: '', busy: false, error: '' }

/** The message that opens the menu for a thread, for the shell's command palette. */
export const openWakeMenu = (threadId: string) => Message.Opened({ threadId })
