import { Mount } from '@effect/ui'
import { Effect, Stream } from 'effect'
import { css } from '../design/css.ts'

/**
 * DSH's tooltip on an icon button (owner round 4, r4-img4): a small dark bubble beside the control, after a short hover
 * (`tipDelay`) or on keyboard focus. One for the whole page: any element with `data-tip="<words>"` gets it, beside it on the side
 * `data-tip-side` names (`right`, `left`, `top`, `bottom`; `top` by default). The bubble is a manual popover, so it sits
 * in the top layer above every pane and is never clipped by a scroll box. The control keeps its own `aria-label`; the
 * bubble only shows it to a pointer. A long text wraps, so a cut line's tip reads whole; `data-tip-when="cut"` shows it
 * only while its element's text is cut (`stackText`, `@maocode/web-plugin/stack-card`). A tip that changes under the
 * pointer or the focus shows its new words at once (GitHub's and DSH's copy buttons): a press on Copy reads "Copied".
 */

/**
 * DSH's (Radix's TooltipProvider) and Linear's timing: the first hover tip after a short rest, the next one at once while
 * the pointer moves between tipped controls (`skipWindow` after the last tip hid). Focus shows a tip at once.
 */
const tipTiming = { first: 300, skipWindow: 400 }

export const tipDelay = (input: { readonly now: number; readonly lastHiddenAt: number | null }) =>
  input.lastHiddenAt !== null && input.now - input.lastHiddenAt <= tipTiming.skipWindow ? 0 : tipTiming.first

/** The gap between the control and the bubble, and to the window's edge. */
const gap = 6

const bubble = css.class({
  position: 'fixed',
  inset: 'auto',
  margin: 0,
  maxWidth: 'min(420px, calc(100vw - 12px))',
  paddingBlock: 0.5,
  paddingInline: 1,
  border: 0,
  borderRadius: 'md',
  backgroundColor: 'bg-inverse',
  color: 'fg-inverse',
  fontSize: 'sm',
  lineHeight: 'tight',
  pointerEvents: 'none',
  whiteSpace: 'pre-wrap',
  overflowWrap: 'anywhere',
})

/** A `data-tip-when="cut"` element whose text fits: its tip would repeat what it already shows. */
const fits = (target: HTMLElement) => target.dataset['tipWhen'] === 'cut' && target.scrollWidth <= target.clientWidth

type Side = 'right' | 'left' | 'top' | 'bottom'
const sideOf = (value: string | undefined): Side => (value === 'right' || value === 'left' || value === 'bottom' ? value : 'top')

/** Where the bubble goes beside `anchor`, kept inside the window. */
const place = (input: { readonly anchor: DOMRect; readonly tip: DOMRect; readonly side: Side }) => {
  const { anchor, tip } = input
  const byside = {
    right: { left: anchor.right + gap, top: anchor.top + anchor.height / 2 - tip.height / 2 },
    left: { left: anchor.left - gap - tip.width, top: anchor.top + anchor.height / 2 - tip.height / 2 },
    top: { left: anchor.left + anchor.width / 2 - tip.width / 2, top: anchor.top - gap - tip.height },
    bottom: { left: anchor.left + anchor.width / 2 - tip.width / 2, top: anchor.bottom + gap },
  } satisfies Readonly<Record<Side, { readonly left: number; readonly top: number }>>
  const at = byside[input.side]
  return {
    left: Math.min(Math.max(gap, at.left), globalThis.innerWidth - tip.width - gap),
    top: Math.min(Math.max(gap, at.top), globalThis.innerHeight - tip.height - gap),
  }
}

export const Tips = Mount.makeStream('ShellTips', { args: {} }, (host: Element) =>
  Stream.callback<never>(() =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const tip = document.createElement('div')
        tip.className = bubble
        tip.setAttribute('popover', 'manual')
        tip.setAttribute('role', 'tooltip')
        tip.dataset['shellTip'] = ''
        host.append(tip)
        let timer: ReturnType<typeof globalThis.setTimeout> | undefined
        let shownFor: Element | null = null
        /** The tipped element under the pointer, kept across a press (which hides the bubble but not the hover). */
        let hovered: HTMLElement | null = null
        /** When the last shown tip hid: a tip asked for soon after shows at once. */
        let lastHiddenAt: number | null = null
        const hide = () => {
          globalThis.clearTimeout(timer)
          if (shownFor !== null) lastHiddenAt = globalThis.performance.now()
          shownFor = null
          if (tip.matches(':popover-open')) tip.hidePopover()
        }
        const show = (target: HTMLElement) => {
          const words = target.dataset['tip'] ?? ''
          if (words === '' || !target.isConnected || fits(target)) return
          shownFor = target
          tip.textContent = words
          if (!tip.matches(':popover-open')) tip.showPopover()
          const at = place({ anchor: target.getBoundingClientRect(), tip: tip.getBoundingClientRect(), side: sideOf(target.dataset['tipSide']) })
          tip.style.left = `${at.left}px`
          tip.style.top = `${at.top}px`
        }
        const targetOf = (event: Event) => (event.target instanceof Element ? event.target.closest<HTMLElement>('[data-tip]') : null)
        const onOver = (event: Event) => {
          const target = targetOf(event)
          hovered = target
          if (target === shownFor) return
          hide()
          if (target === null) return
          const delay = tipDelay({ now: globalThis.performance.now(), lastHiddenAt })
          if (delay === 0) show(target)
          else timer = globalThis.setTimeout(() => show(target), delay)
        }
        const onFocus = (event: Event) => {
          const target = targetOf(event)
          // A keyboard's focus shows the tip at once; a click's focus does not (the pointer already saw it).
          if (target === null || !target.matches(':focus-visible')) return
          hide()
          // A popover that closes or opens hands the focus over inside its own show: the bubble shows once that is done.
          queueMicrotask(() => (document.activeElement === target ? show(target) : undefined))
        }
        const onKey = (event: KeyboardEvent) => (event.key === 'Escape' ? hide() : undefined)
        // A control that answers a press by renaming itself (Copy → Copied) says so in its tip at once.
        const renamed = new MutationObserver(records => {
          for (const record of records) {
            const target = record.target
            if (!(target instanceof HTMLElement) || target.dataset['tip'] === record.oldValue) continue
            if (target === hovered || target === document.activeElement) {
              hide()
              show(target)
            }
          }
        })
        renamed.observe(document.body, { subtree: true, attributes: true, attributeFilter: Array.of('data-tip'), attributeOldValue: true })
        document.addEventListener('pointerover', onOver, { passive: true })
        document.addEventListener('pointerdown', hide, { passive: true, capture: true })
        document.addEventListener('focusin', onFocus)
        document.addEventListener('focusout', hide)
        document.addEventListener('scroll', hide, { passive: true, capture: true })
        document.addEventListener('keydown', onKey)
        return () => {
          hide()
          renamed.disconnect()
          document.removeEventListener('pointerover', onOver)
          document.removeEventListener('pointerdown', hide, { capture: true })
          document.removeEventListener('focusin', onFocus)
          document.removeEventListener('focusout', hide)
          document.removeEventListener('scroll', hide, { capture: true })
          document.removeEventListener('keydown', onKey)
          tip.remove()
        }
      }),
      remove => Effect.sync(remove),
    ).pipe(Effect.andThen(Effect.never)),
  ),
)
