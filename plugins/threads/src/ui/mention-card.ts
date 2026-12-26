/**
 * A reference's hover card and its click (DSH's `HoverCardGroup` over its inline references, and `reference-activation`):
 * a pointer that rests on a reference, or focus on it, shows a small card with its icon, its label and the lines its
 * plugin declares (a skill's description, a thread's project and age, an agent's description and model, a file's whole
 * path). A click runs the page command its plugin declares (a thread opens beside, a backlog item opens the board) the
 * way a palette row does; a kind with none pins the card, so a phone, which has no hover, reads it with a tap.
 *
 * A mouse on its way from a reference to its card keeps that card, whatever reference it crosses (`SafeTriangle`).
 *
 * One card per bound root, placed against the reference with the room the viewport leaves; Escape and a press anywhere
 * else close it. The references are found by their `data-mention-chip` attributes, so a sent message and the composer
 * bind the same way.
 *
 * A kind may declare buttons under the lines (`MentionChip.actions`: a file's Show in Finder, as VS Code's Reveal in
 * Finder and DSH's image menu): a click pins the card and moves the focus to its first button, so the keyboard reaches
 * it; Escape closes the card and hands the focus back to the reference.
 */
import { Effect, FiberHandle, Option, Schema, Stream } from 'effect'
import { css } from '@notrecode/design/css'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import type { PaletteCommand } from '@notrecode/web-plugin/palette-command'
import { SafeTriangle } from '@notrecode/web-plugin/safe-triangle'
import { mentionClose, mentionOpen } from '@notrecode/threads/web/composer-field'
import { composerRequest } from '@notrecode/web-plugin/composer-requests'
import { ChipAction } from '@notrecode/threads/web/mention-chips'

const styles = {
  card: css.class({
    position: 'fixed',
    zIndex: 40,
    boxSizing: 'border-box',
    display: 'flex',
    flexDirection: 'column',
    gap: 0.5,
    maxWidth: 'min(320px, calc(100vw - 16px))',
    paddingBlock: 1,
    paddingInline: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    boxShadow: 'popover',
    color: 'fg',
    fontSize: 'sm',
    lineHeight: 'snug',
    overflowWrap: 'anywhere',
  }),
  head: css.class({ display: 'flex', alignItems: 'center', gap: 0.75, minWidth: 0, fontWeight: 'medium', color: 'fg' }),
  line: css.class({ margin: 0, color: 'fg-muted' }),
  gone: css.class({ margin: 0, color: 'danger-ink' }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 0.5, marginTop: 0.5, marginInline: -1 }),
}

const decodeActions = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(ChipAction)))

/** The card's buttons for a reference, from its `data-actions`: each runs its page command and closes the card. */
const actionsOf = (chip: HTMLElement) => Option.getOrElse(decodeActions(chip.dataset.actions ?? '[]'), () => [])

/** How long a pointer rests on a reference before its card shows, and lingers off it before the card goes. */
const showDelay = 350
const hideDelay = 150

const chipOf = (target: EventTarget | null): HTMLElement | null =>
  target instanceof Element ? (target.closest<HTMLElement>('[data-mention-chip]') ?? null) : null

/** The card's nodes for a reference: its own face as the head, then its lines. */
const cardNodes = (chip: HTMLElement): ReadonlyArray<Node> => {
  const head = document.createElement('div')
  head.className = styles.head
  for (const node of chip.querySelectorAll('[data-part="chip-face"] > *')) head.append(node.cloneNode(true))
  const lines = (chip.dataset.card ?? '').split('\n').filter(line => line !== '')
  const paragraph = (text: string, className: string) => {
    const node = document.createElement('p')
    node.className = className
    node.textContent = text
    return node
  }
  const actions = actionsOf(chip)
  const row = document.createElement('div')
  row.className = styles.actions
  row.dataset.part = 'mention-card-actions'
  for (const action of actions) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = buttonClasses.ghost
    button.textContent = action.label
    button.dataset.cardCommand = action.command
    button.dataset.cardInput = JSON.stringify(action.input)
    row.append(button)
  }
  return [
    head,
    ...lines.map(line => paragraph(line, styles.line)),
    ...(chip.dataset.state === 'gone' ? [paragraph('Not found: it was removed, or this installation cannot read it.', styles.gone)] : []),
    ...(actions.length === 0 ? [] : [row]),
  ]
}

const decodeInput = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))

/** The page command a reference's click runs, from its `data-open-command` and `data-open-input`, or `null`. */
const openOf = (chip: HTMLElement): PaletteCommand | null => {
  const command = chip.dataset.openCommand ?? ''
  if (command === '') return null
  return { id: command, input: Option.getOrElse(decodeInput(chip.dataset.openInput ?? '{}'), () => ({})) }
}

/** Shows the references' cards and runs their clicks inside `root` for as long as the scope stays open. */
export const bindMentionCards = Effect.fn('mention cards bind')(function* (input: { readonly root: HTMLElement }) {
  const root = input.root
  const card = document.createElement('div')
  card.className = styles.card
  card.setAttribute('role', 'tooltip')
  card.dataset.part = 'mention-card'
  let shownFor: HTMLElement | null = null
  let pinned = false
  let timer: ReturnType<typeof setTimeout> | undefined
  /** The mouse left the shown reference and may be on its way to the card; `crossed` is the other reference it is over. */
  let aiming = false
  let crossed: HTMLElement | null = null
  const watch = yield* FiberHandle.makeRuntime<never>()

  /** Drops what was about to happen: a rest, a linger, or the watch on the way to the card. */
  const settle = () => {
    clearTimeout(timer)
    crossed = null
    if (!aiming) return
    aiming = false
    watch(Effect.void)
  }
  const later = (run: () => void, delay: number) => {
    settle()
    timer = setTimeout(run, delay)
  }

  const place = (chip: HTMLElement) => {
    const box = chip.getBoundingClientRect()
    const gap = 6
    const width = card.offsetWidth
    const height = card.offsetHeight
    const left = Math.min(Math.max(8, box.left), globalThis.innerWidth - width - 8)
    const below = box.bottom + gap + height <= globalThis.innerHeight
    card.style.left = `${left}px`
    card.style.top = `${below ? box.bottom + gap : Math.max(8, box.top - gap - height)}px`
  }

  const show = (chip: HTMLElement, pin: boolean) => {
    settle()
    pinned = pin
    if (shownFor !== chip) {
      shownFor?.removeAttribute('aria-describedby')
      shownFor = chip
      card.replaceChildren(...cardNodes(chip))
      // A card with buttons is something to act in, not a description to read.
      card.setAttribute('role', card.querySelector('[data-card-command]') === null ? 'tooltip' : 'dialog')
    }
    card.id = `${chip.id === '' ? 'mention' : chip.id}-card`
    chip.setAttribute('aria-describedby', card.id)
    if (!card.isConnected) globalThis.document.body.append(card)
    place(chip)
  }

  const hide = () => {
    settle()
    shownFor?.removeAttribute('aria-describedby')
    shownFor = null
    pinned = false
    card.remove()
  }

  const aim = (from: { readonly x: number; readonly y: number }) => {
    settle()
    aiming = true
    watch(
      SafeTriangle.gaveUp({ from, card }).pipe(
        Stream.runForEach(() =>
          Effect.sync(() => {
            if (!aiming) return
            if (crossed === null) later(hide, hideDelay)
            else show(crossed, false)
          }),
        ),
      ),
    )
  }

  const onOver = (event: PointerEvent) => {
    const chip = chipOf(event.target)
    if (chip === null || event.pointerType !== 'mouse') return
    if (chip === shownFor) settle()
    else if (aiming) crossed = chip
    else later(() => show(chip, false), shownFor === null ? showDelay : 0)
  }
  const onOut = (event: PointerEvent) => {
    const chip = chipOf(event.target)
    if (chip === null || pinned || event.pointerType !== 'mouse') return
    if (event.relatedTarget instanceof Node && chip.contains(event.relatedTarget)) return
    if (event.relatedTarget instanceof Node && card.contains(event.relatedTarget)) return
    if (aiming) crossed = null
    else if (chip === shownFor) aim({ x: event.clientX, y: event.clientY })
    else later(hide, hideDelay)
  }
  const onCardOut = (event: PointerEvent) => {
    if (pinned || (event.relatedTarget instanceof Node && (card.contains(event.relatedTarget) || chipOf(event.relatedTarget) === shownFor))) return
    later(hide, hideDelay)
  }
  const onFocus = (event: FocusEvent) => {
    const chip = chipOf(event.target)
    if (chip !== null && chip.matches(':focus-visible')) show(chip, false)
  }
  const onBlur = (event: FocusEvent) => {
    if (chipOf(event.target) !== null && !pinned) hide()
  }
  const onClick = (event: MouseEvent) => {
    const chip = chipOf(event.target)
    if (chip === null || chip.dataset.state === 'pending') return
    event.preventDefault()
    const open = openOf(chip)
    if (open !== null) {
      hide()
      composerRequest({ _tag: 'RunPage', command: open })
      return
    }
    if (pinned && shownFor === chip) hide()
    else {
      show(chip, true)
      card.querySelector<HTMLElement>('[data-card-command]')?.focus()
    }
  }
  const onCardClick = (event: MouseEvent) => {
    const button = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-card-command]') : null
    if (button === null) return
    const command = { id: button.dataset.cardCommand ?? '', input: Option.getOrElse(decodeInput(button.dataset.cardInput ?? '{}'), () => ({})) }
    // The focus goes back to the reference first: its focus would show the card again after it closed.
    shownFor?.focus()
    hide()
    composerRequest({ _tag: 'RunPage', command })
  }
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || shownFor === null) return
    // From a card button, the focus goes back to the reference first (its focus would show the card again after it closed).
    if (card.contains(document.activeElement)) shownFor.focus()
    hide()
  }
  const onOutside = (event: PointerEvent) => {
    if (shownFor === null || !(event.target instanceof Node) || card.contains(event.target) || chipOf(event.target) !== null) return
    hide()
  }
  const onMoved = () => {
    if (shownFor !== null) hide()
  }
  // The composer's picked reference, from the keyboard (`composer-editor.ts`): its card opens pinned, as a tap pins it.
  const onAskedOpen = (event: Event) => {
    const chip = chipOf(event.target)
    if (chip !== null) show(chip, true)
  }
  const onAskedClose = () => hide()

  root.addEventListener('pointerover', onOver)
  root.addEventListener('pointerout', onOut)
  root.addEventListener('focusin', onFocus)
  root.addEventListener('focusout', onBlur)
  root.addEventListener('click', onClick)
  root.addEventListener(mentionOpen, onAskedOpen)
  root.addEventListener(mentionClose, onAskedClose)
  card.addEventListener('pointerover', settle)
  card.addEventListener('pointerout', onCardOut)
  card.addEventListener('click', onCardClick)
  globalThis.document.addEventListener('keydown', onKey)
  globalThis.document.addEventListener('pointerdown', onOutside, true)
  globalThis.addEventListener('scroll', onMoved, true)
  globalThis.addEventListener('resize', onMoved)
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      hide()
      root.removeEventListener('pointerover', onOver)
      root.removeEventListener('pointerout', onOut)
      root.removeEventListener('focusin', onFocus)
      root.removeEventListener('focusout', onBlur)
      root.removeEventListener('click', onClick)
      root.removeEventListener(mentionOpen, onAskedOpen)
      root.removeEventListener(mentionClose, onAskedClose)
      globalThis.document.removeEventListener('keydown', onKey)
      globalThis.document.removeEventListener('pointerdown', onOutside, true)
      globalThis.removeEventListener('scroll', onMoved, true)
      globalThis.removeEventListener('resize', onMoved)
    }),
  )
  return yield* Effect.never
})
