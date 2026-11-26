import { draftsCreate, draftsList, DraftSummary } from '@maocode/drafts/contracts'
import { hosted } from '@maocode/docklayout'
import { Deferred, Effect, Queue, Schema, Stream } from 'effect'
import { Command, Mount, type Update } from 'foldkit'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { Button } from 'foldkit-mixins-ui'
import { classes, inlineError, phoneTargets, truncate } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { KernelClient, pageClient } from '../kernel-client.ts'
import { ButtonStyles, pressable } from '../ui/button.ts'
import type { DraftSyncEvent } from './draft-sync.ts'

/**
 * The `draft` panel: one shared draft (plugins/drafts) open, edited and followed live; several people, tabs or agents
 * on the same draft converge through its CRDT. Without a draft it lists the drafts and starts a new one. The layout
 * hosts it (its State persists with the layout); the text itself is never in the State: a Mount binds the field to the
 * draft's Yjs document (`draft-sync.ts`, its own chunk), so typing never round-trips through the Model.
 */

const Status = Schema.Literals(['connecting', 'live', 'saving', 'removed'])

const State = Schema.Struct({
  /** The draft shown; `''` lists the drafts to choose from. */
  draftId: Schema.String,
  title: Schema.String,
  characters: Schema.Int,
  status: Status,
  error: Schema.String,
  drafts: Schema.Array(DraftSummary),
})
type State = typeof State.Type

const Message = defineMessageUnion({
  Listed: { drafts: Schema.Array(DraftSummary) },
  Chose: { draftId: Schema.String, title: Schema.String },
  NewDraft: {},
  Synced: { title: Schema.String, characters: Schema.Int },
  Saving: { saving: Schema.Boolean },
  Removed: {},
  Failed: { message: Schema.String },
})
type Message = typeof Message.Type
export { Message }

const Input = Schema.Struct({ draftId: Schema.optionalKey(Schema.String), title: Schema.optionalKey(Schema.String) })
type Input = typeof Input.Type

const ListDrafts = Command.define('ListDrafts', {
  messages: [Message.Listed, Message.Failed],
  execute: KernelClient.use(client => client.invoke(draftsList, { limit: 50 })).pipe(
    Effect.map(result => Message.Listed({ drafts: result.drafts })),
    Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
  ),
})

const CreateDraft = Command.define('CreateDraft', {
  messages: [Message.Chose, Message.Failed],
  execute: KernelClient.use(client => client.invoke(draftsCreate, { title: 'Untitled draft' })).pipe(
    Effect.map(created => Message.Chose({ draftId: created.draft.id, title: created.draft.title })),
    Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
  ),
})

type EditorMessage = Extract<Message, { readonly _tag: 'Synced' | 'Saving' | 'Failed' | 'Removed' }>

const messageOf = (event: DraftSyncEvent): EditorMessage => {
  switch (event._tag) {
    case 'Synced':
      return Message.Synced({ title: event.title, characters: event.characters })
    case 'Saving':
      return Message.Saving({ saving: event.saving })
    case 'Failed':
      return Message.Failed({ message: event.message })
    case 'Removed':
      return Message.Removed()
  }
}

/**
 * The editor's binding, while its fields are on the page: the page's connection, Yjs and the sync code load here, on
 * the first draft opened.
 */
const DraftEditor = Mount.defineStream('DraftEditor', {
  args: { draftId: Schema.String },
  messages: [Message.Synced, Message.Saving, Message.Failed, Message.Removed],
  execute: ({ element, draftId }) =>
    Stream.callback<EditorMessage>(queue =>
      Effect.gen(function* () {
        const field = element.querySelector('textarea')
        if (field === null) return yield* Effect.never
        const client = yield* Deferred.await(pageClient)
        const { bindDraft, newCursorSession } = yield* Effect.promise(() => import('./draft-sync.ts'))
        // The panel shows the same live carets as the composer, with names from `participants.resolve`.
        const { mountCursorOverlay } = yield* Effect.promise(() => import('./cursor-overlay.ts'))
        const overlay = yield* Effect.acquireRelease(
          Effect.sync(() => mountCursorOverlay({ field, invokeById: client.invokeById })),
          overlay => Effect.sync(() => overlay.destroy()),
        )
        return yield* bindDraft({
          client,
          draftId,
          field,
          titleField: element.querySelector('input[data-draft-title]'),
          emit: event => Queue.offerUnsafe(queue, messageOf(event)),
          cursors: { session: newCursorSession(), render: overlay.render },
        })
      }).pipe(Effect.andThen(Effect.never)),
    ),
})

const initial = (input: Input): State => ({
  draftId: input.draftId ?? '',
  title: input.title ?? '',
  characters: 0,
  status: 'connecting',
  error: '',
  drafts: [],
})

const update = (state: State, message: Message) =>
  Message.match<Update.Return<State, Message, KernelClient>>(message, {
    Listed: ({ drafts }) => ({ model: { ...state, drafts, error: '' } }),
    Chose: ({ draftId, title }) => ({ model: { ...initial({ draftId, title }), drafts: state.drafts } }),
    NewDraft: () => ({ model: { ...state, error: '' }, commands: [CreateDraft()] }),
    Synced: ({ title, characters }) => ({ model: { ...state, title, characters, status: state.status === 'saving' ? 'saving' : 'live', error: '' } }),
    Saving: ({ saving }) => ({ model: { ...state, status: state.status === 'removed' ? 'removed' : saving ? 'saving' : 'live' } }),
    Removed: () => ({ model: { ...state, status: 'removed' } }),
    Failed: ({ message: error }) => ({ model: { ...state, error } }),
  })

const statusWords = {
  connecting: 'Connecting',
  live: 'Live',
  saving: 'Saving',
  removed: 'Deleted',
} satisfies Record<State['status'], string>

const dotBase = { flex: 'none', width: '7px', height: '7px', borderRadius: 'round' } as const

const dots = {
  connecting: css.class(dotBase, { backgroundColor: 'warning' }),
  live: css.class(dotBase, { backgroundColor: 'success' }),
  saving: css.class(dotBase, { backgroundColor: 'accent' }),
  removed: css.class(dotBase, { backgroundColor: 'danger' }),
}

const styles = {
  panel: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    boxSizing: 'border-box',
    height: '100%',
    minHeight: 0,
    padding: 2,
    phone: { padding: 1.5 },
  }),
  header: css.class({ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }),
  title: css.class({
    flex: '1 1 auto',
    minWidth: 0,
    height: '36px',
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'transparent',
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    fontSize: 'md',
    fontWeight: 'semibold',
    _hover: { borderColor: 'border' },
    _focus: { borderColor: 'border-strong', backgroundColor: 'bg-raised' },
    phone: { height: '44px', fontSize: 'base' },
  }),
  status: css.class({
    display: 'inline-flex',
    flex: 'none',
    alignItems: 'center',
    gap: 0.75,
    color: 'fg-muted',
    fontSize: 'xs',
    fontVariantNumeric: 'tabular-nums',
  }),
  text: css.class({
    flex: '1 1 auto',
    minHeight: '160px',
    padding: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    color: 'fg',
    font: 'inherit',
    fontSize: 'base',
    lineHeight: 'base',
    resize: 'none',
    _focus: { borderColor: 'border-strong' },
    '&[readonly]': { color: 'fg-muted' },
  }),
  editor: css.class({ display: 'flex', flexDirection: 'column', gap: 1, flex: '1 1 auto', minHeight: 0 }),
  list: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, margin: 0, padding: 0, listStyle: 'none', overflowY: 'auto' }),
  row: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    width: '100%',
    minHeight: '36px',
    paddingInline: 1,
    borderWidth: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    fontSize: 'md',
    textAlign: 'left',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    phone: { minHeight: '44px' },
  }),
  meta: css.class({ flex: 'none', marginLeft: 'auto', color: 'fg-subtle', fontSize: 'xs', fontVariantNumeric: 'tabular-nums' }),
  heading: css.class({ margin: 0, fontSize: 'md', fontWeight: 'semibold' }),
  empty: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' }),
}

const NewStyle = ButtonStyles.primarySm

const pickerView = (state: State, h: HtmlBuilder<Message>): Html =>
  h.div(
    [h.Class(classes(styles.panel, phoneTargets)), h.DataAttribute('draft-picker', '')],
    [
      h.div(
        [h.Class(styles.header)],
        [
          h.h2([h.Class(styles.heading)], ['Shared drafts']),
          // No draft yet: the empty state below carries the one action, so it is not drawn twice.
          ...(state.drafts.length === 0
            ? []
            : [
                Button.view(
                  { label: 'New draft', style: NewStyle, onClick: Message.NewDraft(), attributes: { button: [h.Id('draft-new'), h.Class(styles.meta)] } },
                  h,
                ),
              ]),
        ],
      ),
      state.drafts.length === 0
        ? h.div(
            [h.Id('drafts-empty')],
            [
              h.p([h.Class(styles.empty)], ['No shared drafts yet.']),
              Button.view(
                {
                  label: 'New draft',
                  style: NewStyle,
                  onClick: Message.NewDraft(),
                  attributes: { button: [h.Id('draft-new'), h.Class(pressable)] },
                },
                h,
              ),
            ],
          )
        : h.ul(
            [h.Class(styles.list)],
            state.drafts.map(draft =>
              h.keyed('li')(
                draft.id,
                [],
                [
                  h.button(
                    [
                      h.Type('button'),
                      h.Class(styles.row),
                      h.DataAttribute('draft-pick', draft.id),
                      h.OnClick(Message.Chose({ draftId: draft.id, title: draft.title })),
                    ],
                    [h.span([h.Class(truncate)], [draft.title]), h.span([h.Class(styles.meta)], [`${draft.characters} chars`])],
                  ),
                ],
              ),
            ),
          ),
      state.error === '' ? null : h.p([h.Class(inlineError), h.Role('alert')], [state.error]),
    ],
  )

/** The editor: the title and the text are uncontrolled fields the Mount keeps in step with the draft. */
const editorView = (state: State, h: HtmlBuilder<Message>): Html =>
  h.keyed('div')(
    state.draftId,
    [h.Class(classes(styles.panel, phoneTargets)), h.DataAttribute('draft', state.draftId), h.OnMount(DraftEditor({ draftId: state.draftId }))],
    [
      h.div(
        [h.Class(styles.header)],
        [
          h.input([h.Type('text'), h.Class(styles.title), h.DataAttribute('draft-title', ''), h.AriaLabel('Draft title'), h.Placeholder(state.title)]),
          h.span(
            [h.Class(styles.status), h.DataAttribute('draft-status', state.status), h.AriaLive('polite')],
            [h.span([h.Class(dots[state.status])], []), `${statusWords[state.status]} · ${state.characters}`],
          ),
        ],
      ),
      h.div(
        [h.Class(styles.editor)],
        [
          h.textarea([
            h.Class(styles.text),
            h.DataAttribute('draft-text', ''),
            h.AriaLabel(state.title === '' ? 'Draft text' : `${state.title} text`),
            h.Readonly(state.status === 'connecting' || state.status === 'removed'),
            h.Spellcheck(true),
          ]),
        ],
      ),
      state.error === '' ? null : h.p([h.Class(inlineError), h.Role('alert')], [state.error]),
    ],
  )

const view = defineView<State, Message, Input>((state, _input, h) => (state.draftId === '' ? pickerView(state, h) : editorView(state, h)))

export const body = hosted({
  State,
  Message,
  Input,
  init: input => (input.draftId === undefined ? [initial(input), [ListDrafts()]] : initial(input)),
  update: (state, message) => update(state, message),
  render: options => options.h.submodel({ slotId: options.slotId, view, model: options.state, viewInputs: options.input, toParentMessage: options.wrap }),
})
