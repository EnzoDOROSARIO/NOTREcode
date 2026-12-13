/**
 * An empty thread's three starter tasks as a lazy island (VISION §2.14): `thread-view.ts` draws an empty host above the
 * composer of an empty thread and mounts this chunk there, so the page carries neither the operation's contract nor its
 * rows. Picking a task writes the prompt into the composer and tells the page the new draft; it never sends, and the rows
 * wait while the first-run card is on screen, so the empty page keeps to one prompt at a time (§2.13).
 */
import { Effect, Option, Queue, Schema, Stream } from 'effect'
import { css } from '@notrecode/design/css'
import { KernelClient } from '../kernel-client.ts'
import { composerFieldIn } from './composer-field.ts'

/** The fields of `starters.list` a row draws; the source and the prompt ride along, only the title and the prompt show. */
const StarterRow = Schema.Struct({ id: Schema.String, title: Schema.String, prompt: Schema.String })
const StarterAnswer = Schema.Struct({ tasks: Schema.Array(StarterRow) })

const styles = {
  list: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, marginBottom: 1 }),
  row: css.class({
    display: 'block',
    width: '100%',
    minHeight: '32px',
    paddingBlock: 0.5,
    paddingInline: 1.25,
    overflow: 'hidden',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    textAlign: 'left',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    cursor: 'pointer',
    transitionProperty: 'background-color, color, border-color',
    transitionDuration: 'fast',
    transitionTimingFunction: 'hover',
    _hover: { backgroundColor: 'bg-hover', color: 'fg', borderColor: 'border-strong' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '2px' },
    phone: { minHeight: '44px' },
  }),
}

export interface StarterHost<Message> {
  /** The empty host `thread-view.ts` draws above the composer: the rows live inside it. */
  readonly element: Element
  /** The page message that records the field's text (`Message.UpdatedDraft`). */
  readonly received: (value: { readonly tasks: ReadonlyArray<typeof StarterRow.Type> }) => Message
  readonly selected: (value: { readonly id: string }) => Message
}

/**
 * The three tasks for this project, drawn into the host once it is mounted. A plugin that is off, or a page without a
 * project, answers few or no tasks: the host stays empty and the page says nothing, because a missing suggestion is not a
 * failure. Reading the answer costs the page one operation nobody else calls.
 */
export const tasks = <Message>(host: StarterHost<Message>) =>
  Stream.callback<Message, never, KernelClient>(emit =>
    Effect.gen(function* () {
      if (!(host.element instanceof HTMLElement)) return yield* Effect.never
      const element = host.element
      const column = element.parentElement
      const field = column === null || column === undefined ? null : composerFieldIn(column)
      const client = yield* KernelClient
      const answer = yield* client.invokeById('starters.list', {}).pipe(Effect.orElseSucceed(() => null))
      const decoded = Option.getOrNull(Schema.decodeUnknownOption(StarterAnswer)(answer))
      if (decoded === null || decoded.tasks.length === 0) return yield* Effect.never
      Queue.offerUnsafe(emit, host.received({ tasks: decoded.tasks }))
      const list = document.createElement('div')
      list.className = styles.list
      list.dataset['part'] = 'starters'
      list.setAttribute('aria-label', 'Starter tasks')
      for (const [index, task] of decoded.tasks.entries()) {
        const button = document.createElement('button')
        button.type = 'button'
        button.id = `starter-${index}`
        button.className = styles.row
        button.dataset['starter'] = task.id
        button.dataset['tip'] = task.prompt
        button.textContent = task.title
        button.addEventListener('click', () => {
          Queue.offerUnsafe(emit, host.selected({ id: task.id }))
          if (field !== null) field.focus()
        })
        list.append(button)
      }
      element.append(list)
      return yield* Effect.never
    }),
  )
