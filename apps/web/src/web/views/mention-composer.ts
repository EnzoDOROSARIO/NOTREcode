/**
 * The thread composer's `@` completion as a lazy island: `thread-view.ts` draws an empty host before its form and mounts
 * this chunk there, so the page carries no part of it — not the rows, not the grammar, not the keys. The host is the one
 * thing the shell owns; this module reads the field, fills the host with the list, and reports an insertion through the
 * composer's own `UpdatedDraft`.
 *
 * The keys it takes while the list shows arrive from a capture listener, before the composer's own keydown: the list owns
 * the arrows, Enter, Tab and Escape, so a menu never sends the message it is completing.
 */
import { Mentions } from '@maocode/agent-loop/mention-tokens'
import { Deferred, Effect, Queue, Stream } from 'effect'
import { css } from '../design/css.ts'
import { KernelClient, pageClient } from '../kernel-client.ts'
import { type MentionRow, MentionRows } from './mention-rows.ts'

/** The open list: the rows for the mention being typed, the active one, and what could not be listed. */
export interface MentionList {
  readonly query: string
  readonly rows: ReadonlyArray<MentionRow>
  readonly active: number
  readonly error: string
}

/** What the read answered for a draft: `query: null` means the draft holds no mention being completed. */
export interface MentionAnswer {
  readonly query: string | null
  readonly rows: ReadonlyArray<MentionRow>
  readonly error: string
}

/** The completion's own decisions, apart from its DOM: what a draft asks for, what a read answers, and what a key moves. */
export class MentionCompletion {
  /**
   * The list a draft asks for: the mention being typed (`see @src/ma` → `src/ma`), or `null` when the draft ends in no
   * mention — a space after a complete token, or text that mentions nothing.
   */
  static readonly asked = (draft: string): string | null => Mentions.queryOf(draft)

  /**
   * The list a read answers with, or `null` when the answer no longer speaks for the draft: a newer draft owns the list,
   * and a read that says the draft holds no mention closes it.
   */
  static readonly arrived = (input: { readonly draft: string; readonly answer: MentionAnswer }): MentionList | null => {
    const { query, rows, error } = input.answer
    if (query === null || MentionCompletion.asked(input.draft) !== query) return null
    return { query, rows, active: 0, error }
  }

  /** The active row after `delta` arrows, kept inside the list so it never names a row that is not there. */
  static readonly moved = (input: { readonly active: number; readonly count: number; readonly delta: number }): number =>
    Math.max(0, Math.min(input.active + input.delta, Math.max(input.count - 1, 0)))

  /** The draft a pick produces, or `null` when the list has no row at that position. */
  static readonly picked = (input: { readonly draft: string; readonly list: MentionList; readonly index: number }): string | null => {
    const row = input.list.rows[input.index]
    return row === undefined ? null : Mentions.replace({ text: input.draft, mention: { kind: row.kind, target: row.target }, tail: ' ' })
  }
}

const styles = {
  menu: css.class({
    display: 'flex',
    flexDirection: 'column',
    maxHeight: '38dvh',
    marginBottom: 0.5,
    overflowY: 'auto',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    boxShadow: 'raised',
  }),
  group: css.class({ margin: 0, paddingInline: 1.25, paddingBlock: 0.25, color: 'fg-subtle', fontSize: 'xs' }),
  row: css.class({
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: 0,
    minHeight: '32px',
    paddingBlock: 0.25,
    paddingInline: 1.25,
    border: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    textAlign: 'left',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    '&[data-active="true"]': { backgroundColor: 'bg-hover' },
    phone: { minHeight: '44px' },
  }),
  label: css.class({ maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontFamily: 'mono', fontSize: 'xs' }),
  detail: css.class({ color: 'fg-subtle', fontSize: 'xs' }),
  empty: css.class({ margin: 0, paddingInline: 1.25, paddingBlock: 0.5, color: 'fg-subtle', fontSize: 'xs' }),
}

/** The head a row's kind gets once, so the list groups files, threads and agents the way it offers them. */
const groupOf = { file: 'Files', thread: 'Threads', agent: 'Agents' } satisfies Readonly<Record<MentionRow['kind'], string>>

const paragraph = (text: string, className: string) => {
  const node = document.createElement('p')
  node.className = className
  node.textContent = text
  return node
}

/** One row's button: what it draws, the kind it offers and whether the list is on it. */
const rowButton = (input: { readonly row: MentionRow; readonly active: boolean; readonly pick: () => void }) => {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = styles.row
  button.dataset.mention = input.row.kind
  button.dataset.active = input.active ? 'true' : 'false'
  button.setAttribute('role', 'option')
  button.setAttribute('aria-selected', String(input.active))
  const label = document.createElement('span')
  label.className = styles.label
  label.textContent = input.row.label
  const detail = document.createElement('span')
  detail.className = styles.detail
  detail.textContent = input.row.detail
  button.append(label, detail)
  button.addEventListener('click', input.pick)
  return button
}

/** What the list draws for a state: one group head per kind, a row per offer, and the notes a read left behind. */
const drawn = (state: MentionList, pick: (index: number) => void): ReadonlyArray<Node> => {
  const built: Array<Node> = []
  let group = ''
  for (const [index, row] of state.rows.entries()) {
    if (row.kind !== group) {
      group = row.kind
      built.push(paragraph(groupOf[row.kind], styles.group))
    }
    built.push(rowButton({ row, active: index === state.active, pick: () => pick(index) }))
  }
  if (state.rows.length === 0) built.push(paragraph('No match', styles.empty))
  if (state.error !== '') {
    const failure = paragraph(state.error, styles.empty)
    failure.setAttribute('role', 'alert')
    built.push(failure)
  }
  return built
}

type Event =
  | { readonly _tag: 'Drafted' }
  | { readonly _tag: 'Keyed'; readonly key: string }
  | { readonly _tag: 'Picked'; readonly index: number }
  | { readonly _tag: 'Closed' }

export interface Host<Message> {
  /** The empty host `thread-view.ts` draws before the form: the list lives inside it while a mention is open. */
  readonly element: Element
  /** The page message that records the field's text (`Message.UpdatedDraft`). */
  readonly updated: (value: { readonly value: string }) => Message
}

/**
 * Binds the composer's field to its list for as long as the host stays mounted: the draft opens, filters and closes the
 * list, the keys move it or take a row, and a pick writes the token into the field and tells the page the new draft. The
 * host carries the panel's ids and thread (`data-menu-id`, `data-thread`), so a thread switch needs no remount.
 */
export const compose = <Message>(host: Host<Message>) =>
  Stream.callback<Message>(emit =>
    Effect.gen(function* () {
      const column = host.element.parentElement
      const form = column?.querySelector('form') ?? null
      const field = form?.querySelector('textarea') ?? null
      if (!(host.element instanceof HTMLElement) || form === null || field === null) return yield* Effect.never
      const mode = host.element
      const events = yield* Queue.unbounded<Event>()
      const menu = document.createElement('div')
      menu.id = mode.dataset.menuId ?? 'mentions'
      menu.className = styles.menu
      menu.setAttribute('role', 'listbox')
      menu.setAttribute('aria-label', 'Mentions')
      const pick = (index: number) => Queue.offerUnsafe(events, { _tag: 'Picked', index })
      /** The list as the page shows it: `null` while it is closed, which is also what the keys consult. */
      let list: MentionList | null = null
      const shown = (): MentionList | null => list

      const paint = (next: MentionList | null) => {
        if (next === null) {
          menu.remove()
          return
        }
        menu.replaceChildren(...drawn(next, pick))
        if (!menu.isConnected) host.element.append(menu)
      }
      const onInput = () => Queue.offerUnsafe(events, { _tag: 'Drafted' })
      const onClosed = () => Queue.offerUnsafe(events, { _tag: 'Closed' })
      const onKey = (event: KeyboardEvent) => {
        const current = shown()
        if (current === null || event.target !== field || event.isComposing) return
        const plain = !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey
        const owns =
          event.key === 'ArrowDown' ||
          event.key === 'ArrowUp' ||
          event.key === 'Escape' ||
          (current.rows.length > 0 && ((event.key === 'Enter' && plain) || event.key === 'Tab'))
        if (!owns) return
        event.preventDefault()
        event.stopPropagation()
        Queue.offerUnsafe(events, { _tag: 'Keyed', key: event.key })
      }

      field.addEventListener('input', onInput)
      form.addEventListener('submit', onClosed)
      globalThis.document.addEventListener('keydown', onKey, true)
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          field.removeEventListener('input', onInput)
          form.removeEventListener('submit', onClosed)
          globalThis.document.removeEventListener('keydown', onKey, true)
          menu.remove()
        }),
      )

      /** The rows the draft's mention asks for: the same sources every other view reads, through the page's client. */
      const read = (draft: string) =>
        Deferred.await(pageClient).pipe(
          Effect.flatMap(client => MentionRows.load({ draft, threadId: mode.dataset.thread ?? '' }).pipe(Effect.provideService(KernelClient, client))),
        )

      const close = () => {
        paint(null)
        list = null
      }

      while (true) {
        const event = yield* Queue.take(events)
        const draft = field.value
        if (event._tag === 'Closed' || (event._tag === 'Keyed' && event.key === 'Escape')) {
          close()
          continue
        }
        if (event._tag === 'Keyed' || event._tag === 'Picked') {
          if (list === null) continue
          // oxlint-disable-next-line antislop/no-passthrough-variable -- a narrowing snapshot: the branch below reassigns `list`
          const current: MentionList = list
          if (event._tag === 'Keyed' && event.key !== 'Enter' && event.key !== 'Tab') {
            const active = MentionCompletion.moved({ active: current.active, count: current.rows.length, delta: event.key === 'ArrowDown' ? 1 : -1 })
            list = { ...current, active }
            paint(list)
            continue
          }
          const value = MentionCompletion.picked({ draft, list: current, index: event._tag === 'Picked' ? event.index : current.active })
          if (value === null) continue
          field.value = value
          Queue.offerUnsafe(emit, host.updated({ value }))
          field.focus()
          close()
          continue
        }
        const query = MentionCompletion.asked(draft)
        if (query === null) {
          close()
          continue
        }
        const answer = yield* read(draft)
        const next = MentionCompletion.arrived({ draft, answer })
        if (next === null) {
          close()
          continue
        }
        list = next
        paint(next)
      }
    }),
  )
