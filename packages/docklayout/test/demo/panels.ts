import { css } from '@maocode/design'
import { Option, Schema } from 'effect'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { hosted } from '../../src/hosted.ts'

/**
 * Demo panel kinds with hosted per-instance state: two Notes panels keep their own text, two Counters their own
 * count, and both survive a reload with the layout. The bodies stand for what a plugin ships in its lazy chunk.
 */

const styles = {
  panel: css.class({ display: 'flex', flexDirection: 'column', gap: 1, padding: 2, height: '100%', boxSizing: 'border-box' }),
  heading: css.class({ margin: 0, fontSize: 'md', fontWeight: 'semibold', color: 'fg' }),
  textarea: css.class({
    flex: '1 1 auto',
    minHeight: '120px',
    padding: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg',
    font: 'inherit',
    fontSize: 'base',
    resize: 'none',
  }),
  row: css.class({ display: 'flex', alignItems: 'center', gap: 1 }),
  button: css.class({
    minWidth: '44px',
    minHeight: '44px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg',
    font: 'inherit',
    fontSize: 'lg',
    cursor: 'pointer',
  }),
  count: css.class({ minWidth: '48px', textAlign: 'center', fontSize: 'xl', fontVariantNumeric: 'tabular-nums' }),
}

const NotesState = Schema.Struct({ text: Schema.String })
const NotesMessage = defineMessageUnion({ Edited: { text: Schema.String } })
const NotesInput = Schema.Struct({ topic: Schema.optionalKey(Schema.String) })

const notesView = defineView<typeof NotesState.Type, typeof NotesMessage.Type, typeof NotesInput.Type>((state, input, h) =>
  h.div(
    [h.Class(styles.panel), h.DataAttribute('notes', input.topic ?? '')],
    [
      h.h2([h.Class(styles.heading)], [input.topic === undefined ? 'Notes' : `Notes · ${input.topic}`]),
      h.textarea([h.Class(styles.textarea), h.AriaLabel('Note'), h.Value(state.text), h.OnInput(text => NotesMessage.Edited({ text }))]),
    ],
  ),
)

export const notesBody = hosted({
  State: NotesState,
  Message: NotesMessage,
  Input: NotesInput,
  init: () => ({ text: '' }),
  update: (_state, message) => ({ model: { text: message.text } }),
  render: options =>
    options.h.submodel({ slotId: options.slotId, view: notesView, model: options.state, viewInputs: options.input, toParentMessage: options.wrap }),
})

const CounterState = Schema.Struct({ count: Schema.Int })
const CounterMessage = defineMessageUnion({ Incremented: {}, Decremented: {} })
const CounterInput = Schema.Struct({})

const counterView = defineView<typeof CounterState.Type, typeof CounterMessage.Type, typeof CounterInput.Type>((state, _input, h) =>
  h.div(
    [h.Class(styles.panel)],
    [
      h.h2([h.Class(styles.heading)], ['Counter']),
      h.div(
        [h.Class(styles.row)],
        [
          h.button([h.Type('button'), h.Class(styles.button), h.AriaLabel('Decrement'), h.OnClick(CounterMessage.Decremented())], ['−']),
          h.output([h.Class(styles.count), h.DataAttribute('count', String(state.count))], [String(state.count)]),
          h.button([h.Type('button'), h.Class(styles.button), h.AriaLabel('Increment'), h.OnClick(CounterMessage.Incremented())], ['+']),
        ],
      ),
    ],
  ),
)

export const counterBody = hosted({
  State: CounterState,
  Message: CounterMessage,
  Input: CounterInput,
  init: () => ({ count: 0 }),
  update: (state, message) => ({ model: { count: message._tag === 'Incremented' ? state.count + 1 : state.count - 1 } }),
  render: options =>
    options.h.submodel({ slotId: options.slotId, view: counterView, model: options.state, viewInputs: options.input, toParentMessage: options.wrap }),
})

/** A status-bar slot item: the number of open panels the shell passes in. */
const StatusInput = Schema.Struct({ panels: Schema.Int })
const StatusState = Schema.Struct({})
const StatusMessage = defineMessageUnion({ Noop: {} })
const statusView = defineView<typeof StatusState.Type, typeof StatusMessage.Type, typeof StatusInput.Type>((_state, input, h) =>
  h.span([h.DataAttribute('status-panels', String(input.panels))], [`${input.panels} panels`]),
)

export const statusBody = hosted({
  State: StatusState,
  Message: StatusMessage,
  Input: StatusInput,
  init: () => ({}),
  update: state => ({ model: state }),
  render: options =>
    options.h.submodel({ slotId: options.slotId, view: statusView, model: options.state, viewInputs: options.input, toParentMessage: options.wrap }),
})

export const isNotes = Schema.is(NotesState)
export const decodeNotes = Schema.decodeUnknownOption(NotesState)
export const noteText = (state: unknown) =>
  Option.getOrElse(
    Option.map(decodeNotes(state), notes => notes.text),
    () => '',
  )
