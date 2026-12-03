/**
 * The thread composer's `@` completion as a lazy island: `thread-view.ts` draws an empty host before its form and mounts
 * this chunk there, so the page carries no part of it — not the rows, not the grammar, not the keys. The host is the one
 * thing the shell owns; this module reads the field, fills the host with the list, and reports an insertion through the
 * composer's own `UpdatedDraft`.
 *
 * The keys it takes while the list shows arrive from a capture listener, before the composer's own keydown: the list owns
 * the arrows, Enter, Tab and Escape, so a menu never sends the message it is completing.
 *
 * A lookup is slow enough to answer the wrong draft: the person types on while a read is out, and that read's rows belong
 * to a mention nobody is typing. The mount owns the generation of the list on screen and of the read it has out, so an
 * edit retires both while the rows stay on screen, marked busy and no longer a choice: an answer that comes back for an
 * earlier draft, or a tap on the retired rows, is dropped instead of painted or inserted. The list leaves only when the
 * draft asks for no mention at all — it must not flicker shut and open on every keystroke.
 */
import { Effect, Fiber, Queue, Stream } from 'effect'
import { css } from '../design/css.ts'
import { KernelClient } from '../kernel-client.ts'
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
  static readonly asked = (draft: string): string | null => MentionRows.queryOf(draft)

  /**
   * The list a read answers with, or `null` when the answer no longer speaks for the draft: `draft` is the field's value
   * when the answer lands, so a read that started before the person typed on does not paint over what they type, and a
   * read that says the draft holds no mention closes it.
   */
  static readonly arrived = (input: { readonly draft: string; readonly answer: MentionAnswer }): MentionList | null => {
    const { query, rows, error } = input.answer
    if (query === null || MentionCompletion.asked(input.draft) !== query) return null
    return { query, rows, active: 0, error }
  }

  /** The active row after `delta` arrows, kept inside the list so it never names a row that is not there. */
  static readonly moved = (input: { readonly active: number; readonly count: number; readonly delta: number }): number =>
    Math.max(0, Math.min(input.active + input.delta, Math.max(input.count - 1, 0)))

  /**
   * The draft a pick produces for a named row, or `null` when the list no longer holds that row: a tap is bound to the row
   * it landed on, so a list that changed under the finger never inserts the row the next one put at that position.
   */
  static readonly chosen = (input: { readonly draft: string; readonly list: MentionList; readonly key: string }): string | null => {
    const row = input.list.rows.find(candidate => candidate.key === input.key)
    return row === undefined ? null : MentionRows.insert({ draft: input.draft, kind: row.kind, target: row.target })
  }

  /** The draft a pick of the list's `index`-th row produces — the keyboard path, which acts on the row it moved to. */
  static readonly picked = (input: { readonly draft: string; readonly list: MentionList; readonly index: number }): string | null => {
    const row = input.list.rows[input.index]
    return row === undefined ? null : MentionCompletion.chosen({ draft: input.draft, list: input.list, key: row.key })
  }
}

const styles = {
  /**
   * The list floats over the page above the field, anchored by `place()` from the field's own box: fixed, so no pane that
   * scrolls or clips moves it, opaque, so the timeline never reads through the rows, and scrollable within the room the
   * visible viewport leaves above the keyboard.
   */
  menu: css.class({
    position: 'fixed',
    zIndex: 30,
    display: 'flex',
    flexDirection: 'column',
    overflowY: 'auto',
    overscrollBehavior: 'contain',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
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
    // A row is a touch target wherever the finger is, not only on a phone-width viewport.
    touch: { minHeight: '44px' },
    phone: { minHeight: '44px' },
  }),
  label: css.class({ maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontFamily: 'mono', fontSize: 'xs' }),
  detail: css.class({ color: 'fg-subtle', fontSize: 'xs' }),
  empty: css.class({ margin: 0, paddingInline: 1.25, paddingBlock: 0.5, color: 'fg-subtle', fontSize: 'xs' }),
}

/** The head a row's kind gets once, so the list groups files, threads and agents the way it offers them. */
const groupOf = { file: 'Files', thread: 'Threads', agent: 'Agents', skill: 'Skills' } satisfies Readonly<Record<MentionRow['kind'], string>>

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
const drawn = (state: MentionList, pick: (key: string) => void): ReadonlyArray<Node> => {
  const built: Array<Node> = []
  let group = ''
  for (const [index, row] of state.rows.entries()) {
    if (row.kind !== group) {
      group = row.kind
      built.push(paragraph(groupOf[row.kind], styles.group))
    }
    built.push(rowButton({ row, active: index === state.active, pick: () => pick(row.key) }))
  }
  if (state.rows.length === 0) built.push(paragraph('No match', styles.empty))
  if (state.error !== '') {
    const failure = paragraph(state.error, styles.empty)
    failure.setAttribute('role', 'alert')
    built.push(failure)
  }
  return built
}

/**
 * What the field, the keys and a tap report while the list is open. A read answers on its own fiber, so it names the
 * list generation it was started for: the mount drops every answer and every pick of a generation it has left behind.
 */
type OpenEvent =
  | { readonly _tag: 'Drafted' }
  | { readonly _tag: 'Keyed'; readonly key: string }
  | { readonly _tag: 'Picked'; readonly row: string; readonly generation: number }
  | { readonly _tag: 'Closed' }
  | {
      readonly _tag: 'Answered'
      readonly generation: number
      readonly threadId: string
      readonly answer: MentionAnswer
    }

export interface Host {
  /** The empty host the composer draws before its form: the list hangs here while a mention is open. */
  readonly element: Element
}

/**
 * Binds the composer's field to its list for as long as the host stays mounted: the draft opens, filters and closes the
 * list, the keys move it or take a row, and a pick writes the token into the field. The host carries the panel's ids and
 * thread (`data-menu-id`, `data-thread`), so a thread switch needs no remount.
 *
 * A pick reports the new draft as a real `input` event on the field, the same one typing produces: the composer records
 * the draft on that path alone, so a pick cannot land after the send it raced and put the sent token back in the field.
 * Nothing here talks to the page: the mount sends no message at all.
 */
export const compose = (host: Host) =>
  Stream.callback<never, never, KernelClient>(() =>
    Effect.gen(function* () {
      const column = host.element.parentElement
      const form = column?.querySelector('form') ?? null
      const field = form?.querySelector('textarea') ?? null
      if (!(host.element instanceof HTMLElement) || form === null || field === null) return yield* Effect.never
      const mode = host.element
      const events = yield* Queue.unbounded<OpenEvent>()
      const menu = document.createElement('div')
      menu.id = mode.dataset.menuId ?? 'mentions'
      menu.className = styles.menu
      menu.setAttribute('role', 'listbox')
      menu.setAttribute('aria-label', 'Mentions')
      /**
       * The list generation: bumped by every edit and every close, so an answer or a tap that belongs to an earlier list
       * is recognised and dropped. A tap names the generation of the rows it landed on, never a position in a later list.
       */
      let generation = 0
      const pick = (rowsGeneration: number) => (key: string) => Queue.offerUnsafe(events, { _tag: 'Picked', row: key, generation: rowsGeneration })
      /** The list as the page shows it: `null` while it is closed, which is also what the keys consult. */
      let list: MentionList | null = null
      /**
       * Whether the rows on screen answer an earlier draft: the read they asked for is out, so the next answer replaces
       * them and no key acts on them in the meantime.
       */
      let busy = false
      /**
       * The draft the rows on screen, or the read they have out, speaks for. The events arrive in a queue, so an `input`
       * can still be waiting when its own answer lands: that draft is already answered, and reporting it again would mark
       * the fresh list busy and take the rows away for a second.
       */
      let speaking: string | null = null
      /** The read the draft has out: an edit interrupts it rather than waiting for an answer nobody is left to want. */
      let lookup: Fiber.Fiber<void> | null = null
      const shown = (): MentionList | null => list

      /**
       * Puts the list above the field, inside what the person can see. The list is a fixed layer of the page, not a child
       * of the composer: a pane that scrolls or clips and a phone keyboard that shrinks the visible viewport both leave it
       * alone, and the rows scroll within the room above the field instead of running under the keyboard.
       */
      const place = () => {
        const view = globalThis.visualViewport
        const visibleTop = view?.offsetTop ?? 0
        const visibleHeight = view?.height ?? globalThis.innerHeight
        // DSH's menus sit on the composer card, as wide as it: the card's box (field and bar), not the field's, anchors
        // the list. A composer drawn outside a card falls back to its form.
        const cardBox = (form.closest('[data-part="composer-card"]') ?? form).getBoundingClientRect()
        const gap = 4
        menu.style.width = `${Math.min(cardBox.width, globalThis.innerWidth - gap * 4)}px`
        menu.style.left = `${Math.max(cardBox.left, gap * 2)}px`
        menu.style.maxHeight = `${Math.max(Math.min(cardBox.top - visibleTop - gap, visibleHeight - gap * 4), 88)}px`
        menu.style.top = `${Math.max(visibleTop, cardBox.top - menu.offsetHeight - gap)}px`
      }

      /**
       * The card moves without the viewport changing (the page above it finishes loading, the dock grows): while the list
       * shows, each frame checks the card's place and moves the list with it.
       */
      let lastTop = Number.NaN
      const follow = () => {
        if (!menu.isConnected) return
        const top = (form.closest('[data-part="composer-card"]') ?? form).getBoundingClientRect().top
        if (top !== lastTop) {
          lastTop = top
          place()
        }
        globalThis.requestAnimationFrame(follow)
      }

      const paint = (next: MentionList | null, rowsGeneration: number) => {
        busy = false
        if (next === null) {
          menu.remove()
          return
        }
        menu.setAttribute('aria-busy', 'false')
        menu.replaceChildren(...drawn(next, pick(rowsGeneration)))
        if (!menu.isConnected) {
          globalThis.document.body.append(menu)
          follow()
        }
        place()
        const active = menu.querySelector('[data-active="true"]')
        // The arrows move the list, not the field: keep the row the keys are on inside the room the viewport left.
        if (active instanceof HTMLElement) active.scrollIntoView({ block: 'nearest' })
      }
      const onInput = () => Queue.offerUnsafe(events, { _tag: 'Drafted' })
      const onClosed = () => Queue.offerUnsafe(events, { _tag: 'Closed' })
      const onKey = (event: KeyboardEvent) => {
        const current = shown()
        if (current === null || event.target !== field || event.isComposing) return
        // The rows a pending read left on screen answer an earlier draft, so the list takes no key of its own from them:
        // Escape still dismisses it, and every other key falls through to the field.
        if (busy && event.key !== 'Escape') return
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

      const onViewport = () => place()
      /** A tap on a row keeps the caret in the field: the list is not a place to type, only a choice to make. */
      const onPointer = (event: PointerEvent) => event.preventDefault()

      field.addEventListener('input', onInput)
      // The chunk loads after the field draws: a draft typed (or filled) before this listener existed is read now.
      if (field.value !== '') onInput()
      form.addEventListener('submit', onClosed)
      globalThis.document.addEventListener('keydown', onKey, true)
      menu.addEventListener('pointerdown', onPointer)
      globalThis.addEventListener('resize', onViewport)
      globalThis.addEventListener('scroll', onViewport, true)
      globalThis.visualViewport?.addEventListener('resize', onViewport)
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          field.removeEventListener('input', onInput)
          form.removeEventListener('submit', onClosed)
          globalThis.document.removeEventListener('keydown', onKey, true)
          globalThis.removeEventListener('resize', onViewport)
          globalThis.removeEventListener('scroll', onViewport, true)
          globalThis.visualViewport?.removeEventListener('resize', onViewport)
          menu.remove()
        }),
      )

      /** The rows the draft's mention asks for: the same sources every other view reads, on the page's one connection. */
      const read = (draft: string) => MentionRows.load({ draft, threadId: mode.dataset.thread ?? '' })

      /**
       * Writes a picked token into the field and closes the list. The new draft is reported as a real `input` event, the
       * same one typing produces: the composer records the draft on that path alone, so a pick cannot land after the send
       * it raced and put the sent token back in the field.
       */
      const take = (value: string) => {
        field.value = value
        field.dispatchEvent(new Event('input', { bubbles: true }))
        field.focus()
        close()
      }

      /** Closes the list and retires its generation: no read still out, and no tap already queued, may answer for it. */
      const close = () => {
        generation += 1
        list = null
        speaking = null
        paint(null, generation)
      }

      while (true) {
        const event = yield* Queue.take(events)
        if (event._tag === 'Closed' || (event._tag === 'Keyed' && event.key === 'Escape')) {
          // A submit or a dismissal ends the list the person was working in, so the read it has out is of no use either.
          if (lookup !== null) yield* Fiber.interrupt(lookup)
          lookup = null
          close()
          continue
        }
        if (event._tag === 'Answered') {
          // A read answers for the generation it was started for and the thread it read: a draft that moved on, or a
          // thread the person switched to, is a list this answer cannot speak for.
          if (event.generation !== generation || event.threadId !== (mode.dataset.thread ?? '')) continue
          const next = MentionCompletion.arrived({ draft: field.value, answer: event.answer })
          if (next === null) {
            close()
            continue
          }
          list = next
          speaking = field.value
          paint(next, generation)
          continue
        }
        if (event._tag === 'Picked') {
          // A tap takes the row it landed on, and only from the list it landed on: a list the next draft replaced inserts
          // nothing, instead of handing the row of its own that moved into that position.
          if (event.generation !== generation || list === null) continue
          const value = MentionCompletion.chosen({ draft: field.value, list, key: event.row })
          if (value === null) continue
          take(value)
          continue
        }
        if (event._tag === 'Keyed') {
          if (list === null) continue
          // oxlint-disable-next-line antislop/no-passthrough-variable -- a narrowing snapshot: the branch below reassigns `list`
          const current: MentionList = list
          if (event.key !== 'Enter' && event.key !== 'Tab') {
            const active = MentionCompletion.moved({ active: current.active, count: current.rows.length, delta: event.key === 'ArrowDown' ? 1 : -1 })
            list = { ...current, active }
            paint(list, generation)
            continue
          }
          const value = MentionCompletion.picked({ draft: field.value, list: current, index: current.active })
          if (value === null) continue
          take(value)
          continue
        }
        // Drafted: the field holds a draft no read has answered yet, so the read still out is interrupted and its rows
        // are retired by the generation bump — a tap on them inserts nothing. Those rows stay on screen, marked busy, for
        // as long as the draft still asks for a mention: the list must not flicker shut and open on every keystroke.
        const draft = field.value
        if (draft === speaking) continue
        if (lookup !== null) yield* Fiber.interrupt(lookup)
        lookup = null
        if (MentionCompletion.asked(draft) === null) {
          close()
          continue
        }
        generation += 1
        speaking = draft
        if (list !== null) {
          busy = true
          menu.setAttribute('aria-busy', 'true')
          place()
        }
        const threadId = mode.dataset.thread ?? ''
        // oxlint-disable-next-line antislop/no-passthrough-variable -- a required snapshot: the answer names the generation the read started in, not the one the field is in when it lands
        const answered = generation
        lookup = yield* read(draft).pipe(
          Effect.flatMap(answer => Queue.offer(events, { _tag: 'Answered' as const, generation: answered, threadId, answer })),
          Effect.asVoid,
          Effect.forkScoped,
        )
      }
    }),
  )
