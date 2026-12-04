/**
 * The composer's picked references drawn as chips over its own field, as DSH's composer draws them
 * (`@dshfiles/rich-composer`, MIT): the textarea keeps the raw tokens — the wire format the agent loop, the CLI, the
 * shared draft and the drafts store read — and a mirror under it draws the same text with each token covered by its
 * chip. The field's text turns transparent only while the mirror holds a chip, so its caret, selection, IME, paste, undo
 * and phone keyboard stay the browser's own.
 *
 * Because the field keeps the token, the chip is exactly the token's width: a wrap, a scroll and a click land where the
 * field says. A chip is atomic, as DSH's: Backspace after it and Delete before it remove it whole (the field's own
 * deletion of the token's range, so Undo puts it back), the arrows step over it, and a caret that lands inside it (a
 * click, a drag) moves to its nearer edge.
 *
 * A token the person is still typing (`@agent:vi` at the end of the draft, the `@` list open on it) stays text: a chip
 * appears once something follows it, which a pick does by writing the token and a space.
 */
import { Mentions, type MentionSpan } from '@maocode/runtime-contracts/mention-tokens'
import { Effect, Queue } from 'effect'
import { css } from '../design/css.ts'
import { type MentionLabels, MentionChips } from './mention-chips.ts'
import { MentionLabelReads } from './mention-labels.ts'

/** The field's layout the mirror copies, so it wraps every line where the field does. */
const mirrorProperties = [
  'box-sizing',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'border-top-width',
  'border-right-width',
  'border-bottom-width',
  'border-left-width',
  'font-family',
  'font-size',
  'font-style',
  'font-weight',
  'font-variant',
  'line-height',
  'letter-spacing',
  'word-spacing',
  'text-transform',
  'text-indent',
  'tab-size',
] as const

const styles = {
  /** The mirror under the composer's field: placed and sized by its mount to the field's own box. */
  mirror: css.class({
    position: 'absolute',
    overflow: 'hidden',
    borderStyle: 'solid',
    borderColor: 'transparent',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'break-word',
    pointerEvents: 'none',
  }),
  /** The token's own place in the field: its text hidden, so every caret position, wrap and scroll stays the field's. */
  slot: css.class({ position: 'relative', color: 'transparent' }),
  /** The reference's face over the token's first line, in DSH's accent. */
  cover: css.class({
    position: 'absolute',
    inset: 0,
    display: 'flex',
    alignItems: 'center',
    gap: 0.5,
    minWidth: 0,
    color: 'accent-ink',
    overflow: 'hidden',
    whiteSpace: 'nowrap',
    '&[data-state="pending"]': { color: 'fg-muted' },
    '&[data-state="gone"]': { color: 'danger-ink', textDecorationLine: 'line-through' },
  }),
}

/** The attribute the composer writes its draft into on the mirror's host. */
const draftAttribute = 'data-draft'

/** The tokens drawn as chips: every one but a token the draft ends on, which the person may still be typing. */
const chipSpans = (value: string): ReadonlyArray<MentionSpan> => Mentions.spans(value).filter(span => span.end < value.length)

/** Where a key or a click leaves the caret around the chips: what the field does, apart from its DOM. */
export class ChipCaret {
  static readonly spans = chipSpans

  /**
   * The range a key removes whole, or `null` when the key edits as usual: Backspace right after a chip (or after a chip
   * and the one space a pick wrote, at the end of the draft), Delete right before one.
   */
  static readonly removed = (input: {
    readonly value: string
    readonly caret: number
    readonly key: 'Backspace' | 'Delete'
  }): readonly [number, number] | null => {
    const spans = chipSpans(input.value)
    if (input.key === 'Delete') {
      const hit = spans.find(span => span.start <= input.caret && input.caret < span.end)
      return hit === undefined ? null : [input.caret, hit.end]
    }
    const hit = spans.find(span => span.start < input.caret && input.caret <= span.end)
    if (hit !== undefined) return [hit.start, input.caret]
    const picked = spans.find(span => span.end === input.caret - 1 && input.caret === input.value.length && input.value[span.end] === ' ')
    return picked === undefined ? null : [picked.start, input.caret]
  }

  /** Where an arrow leaves a caret beside or inside a chip: over it, never into it. `null` when the arrow moves as usual. */
  static readonly stepped = (input: { readonly value: string; readonly caret: number; readonly key: 'ArrowLeft' | 'ArrowRight' }): number | null => {
    const spans = chipSpans(input.value)
    if (input.key === 'ArrowLeft') return spans.find(span => span.start < input.caret && input.caret <= span.end)?.start ?? null
    return spans.find(span => span.start <= input.caret && input.caret < span.end)?.end ?? null
  }

  /** A selection with no edge inside a chip: a caret goes to the chip's nearer edge, a range grows to hold the chip whole. */
  static readonly snapped = (input: { readonly value: string; readonly start: number; readonly end: number }): readonly [number, number] => {
    const spans = chipSpans(input.value)
    const inside = (at: number) => spans.find(span => span.start < at && at < span.end)
    const first = inside(input.start)
    if (input.start === input.end) {
      if (first === undefined) return [input.start, input.end]
      const edge = input.start - first.start <= first.end - input.start ? first.start : first.end
      return [edge, edge]
    }
    return [first?.start ?? input.start, inside(input.end)?.end ?? input.end]
  }
}

/**
 * Draws `field`'s chips in `layer` (an empty element of the composer's form, under the field) for as long as the
 * composer stays mounted. The composer writes its draft into `layer`'s `data-draft`, so a draft the page put in the
 * field (a send that cleared it, a shared draft another person typed) redraws the chips as typing does.
 */
export const bindChips = Effect.fn('composer chips bind')(function* (input: { readonly field: HTMLTextAreaElement; readonly layer: HTMLElement }) {
  const { field, layer } = input
  const asks = yield* Queue.unbounded<ReadonlyArray<MentionSpan>>()
  let labels: MentionLabels = {}
  const asked = new Set<string>()
  let composing = false
  layer.className = styles.mirror
  layer.setAttribute('aria-hidden', 'true')

  const place = () => {
    const style = globalThis.getComputedStyle(field)
    for (const property of mirrorProperties) layer.style.setProperty(property, style.getPropertyValue(property))
    layer.style.left = `${field.offsetLeft}px`
    layer.style.top = `${field.offsetTop}px`
    // The field's client box leaves its scrollbar out: the mirror wraps in the width the field's text has.
    layer.style.width = `${field.clientWidth + field.clientLeft * 2}px`
    layer.style.height = `${field.clientHeight + field.clientTop * 2}px`
    layer.scrollTop = field.scrollTop
  }

  /**
   * A token the field wrapped over several lines (a long path on a phone) is several boxes: its face goes on the first,
   * the token's own tint marks the rest.
   */
  const fit = () => {
    for (const cover of layer.querySelectorAll<HTMLElement>('[data-part="chip-cover"]')) {
      const boxes = cover.parentElement?.getClientRects() ?? []
      const first = boxes[0]
      if (boxes.length < 2 || first === undefined) {
        cover.style.removeProperty('width')
        cover.style.removeProperty('height')
        continue
      }
      cover.style.width = `${first.width}px`
      cover.style.height = `${first.height}px`
    }
  }

  /** The mirror's nodes for a draft: its text, each chip's token under its cover, and a last line the field keeps. */
  const mirrored = (value: string, spans: ReadonlyArray<MentionSpan>): ReadonlyArray<Node> => {
    const nodes: Array<Node> = []
    let at = 0
    for (const span of spans) {
      const face = MentionChips.faceOf(span, labels[MentionChips.key(span)])
      if (face === null) continue
      if (span.start > at) nodes.push(document.createTextNode(value.slice(at, span.start)))
      const slot = document.createElement('span')
      slot.className = styles.slot
      slot.dataset.mentionChip = span.kind
      slot.dataset.mentionTarget = span.target
      slot.dataset.state = face.state
      slot.dataset.tip = MentionChips.describe(face)
      const cover = document.createElement('span')
      cover.className = styles.cover
      cover.dataset.part = 'chip-cover'
      cover.dataset.state = face.state
      cover.append(...MentionChips.faceNodes(face))
      slot.append(document.createTextNode(value.slice(span.start, span.end)), cover)
      nodes.push(slot)
      at = span.end
    }
    // A draft that ends in a line break shows an empty last line in the field; a space keeps it in the mirror too.
    nodes.push(document.createTextNode(`${value.slice(at)} `))
    return nodes
  }

  const draw = () => {
    const value = field.value
    const spans = chipSpans(value)
    if (spans.length === 0) {
      if (layer.childNodes.length > 0) layer.replaceChildren()
      field.removeAttribute('data-chips')
      return
    }
    layer.replaceChildren(...mirrored(value, spans))
    field.dataset.chips = 'true'
    place()
    fit()
    const unasked = spans.filter(span => labels[MentionChips.key(span)] === undefined && !asked.has(MentionChips.key(span)))
    for (const span of unasked) asked.add(MentionChips.key(span))
    if (unasked.length > 0) Queue.offerUnsafe(asks, unasked)
  }

  const select = (start: number, end: number) => {
    if (field.selectionStart !== start || field.selectionEnd !== end) field.setSelectionRange(start, end)
  }

  const onKey = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return
    if (field.selectionStart !== field.selectionEnd) return
    const caret = field.selectionStart
    if (event.key === 'Backspace' || event.key === 'Delete') {
      const range = ChipCaret.removed({ value: field.value, caret, key: event.key })
      // The field deletes the selected range itself: one edit the browser's Undo puts back.
      if (range !== null) select(range[0], range[1])
      return
    }
    if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !event.shiftKey) {
      const to = ChipCaret.stepped({ value: field.value, caret, key: event.key })
      if (to === null) return
      event.preventDefault()
      select(to, to)
    }
  }

  const onSelection = () => {
    if (composing || globalThis.document.activeElement !== field || field.dataset.chips !== 'true') return
    const [start, end] = ChipCaret.snapped({ value: field.value, start: field.selectionStart, end: field.selectionEnd })
    select(start, end)
  }

  /** A pointer over a chip shows its tooltip (a file's path): the field is on top, so it carries the chip's words. */
  const onHover = (event: MouseEvent) => {
    if (field.dataset.chips !== 'true') return
    const over = [...layer.querySelectorAll<HTMLElement>('[data-mention-chip]')].find(slot =>
      [...slot.getClientRects()].some(
        box => event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom,
      ),
    )
    if (over === undefined) field.removeAttribute('title')
    else field.title = over.dataset.tip ?? ''
  }

  const onScroll = () => {
    layer.scrollTop = field.scrollTop
  }
  const onCompositionStart = () => {
    composing = true
  }
  const onCompositionEnd = () => {
    composing = false
  }

  const drafts = new MutationObserver(draw)
  drafts.observe(layer, { attributes: true, attributeFilter: [draftAttribute] })
  const sizes = new ResizeObserver(() => {
    if (field.dataset.chips !== 'true') return
    place()
    fit()
  })
  sizes.observe(field)
  field.addEventListener('input', draw)
  field.addEventListener('keydown', onKey)
  field.addEventListener('scroll', onScroll, { passive: true })
  field.addEventListener('mousemove', onHover)
  field.addEventListener('compositionstart', onCompositionStart)
  field.addEventListener('compositionend', onCompositionEnd)
  globalThis.document.addEventListener('selectionchange', onSelection)
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      drafts.disconnect()
      sizes.disconnect()
      field.removeEventListener('input', draw)
      field.removeEventListener('keydown', onKey)
      field.removeEventListener('scroll', onScroll)
      field.removeEventListener('mousemove', onHover)
      field.removeEventListener('compositionstart', onCompositionStart)
      field.removeEventListener('compositionend', onCompositionEnd)
      globalThis.document.removeEventListener('selectionchange', onSelection)
      field.removeAttribute('data-chips')
      layer.replaceChildren()
    }),
  )
  labels = MentionLabelReads.known(Mentions.spans(field.value))
  draw()

  // The labels arrive on their own: each answer redraws the chips with what it named.
  while (true) {
    const spans = yield* Queue.take(asks)
    const answered = yield* MentionLabelReads.resolve(spans)
    labels = { ...labels, ...answered }
    draw()
  }
})
