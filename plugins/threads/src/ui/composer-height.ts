import { Mount } from '@effect/ui'
import { deviceStore } from '@notrecode/web-plugin/device-store'
import { Effect, Schema, Stream } from 'effect'

/**
 * How tall the composer's field may grow, as the person dragged its top edge (owner 2026-12-17: a long prompt hid the
 * conversation and nothing made the field shorter). The drag sets the field's ceiling, not its height: a short draft
 * stays short, a long one stops there and scrolls inside. Kept per browser, as the context column's width is, and
 * applied to every composer of the page through one CSS variable. Double-click (or Home) goes back to the default.
 */

/** The custom property the field's `maxHeight` reads; unset, the field keeps its default ceiling. */
const composerHeightVariable = '--notre-composer-height'

const store = deviceStore('notrecode.composer.height', Schema.NullOr(Schema.Number), null)

/** One line of the field is the least it keeps; four fifths of the window the most, so the conversation keeps a strip. */
const clamp = (input: { readonly height: number; readonly viewport: number }): number =>
  Math.round(Math.min(Math.max(44, input.height), Math.max(44, input.viewport * 0.8)))

/** A step of the keyboard's arrows: about a line and a half. */
const keyStep = 24

const apply = (height: number | null) => {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  if (height === null) root.style.removeProperty(composerHeightVariable)
  else root.style.setProperty(composerHeightVariable, `${String(height)}px`)
}

/**
 * The handle on the field's top edge: it applies the kept ceiling as it mounts, then follows a drag on the window until
 * the pointer is released, the arrow keys and Home. Dragging up raises the ceiling, down lowers it.
 */
const ResizeComposer = Mount.makeStream('ResizeComposer', { args: {} }, (handle: HTMLElement) =>
  Stream.callback<never>(() =>
    Effect.gen(function* () {
      apply(store.read())
      const field = () => handle.parentElement?.querySelector<HTMLElement>('[data-part="composer-editor"]') ?? null
      const set = (height: number | null) => {
        const next = height === null ? null : clamp({ height, viewport: globalThis.innerHeight })
        apply(next)
        handle.setAttribute('aria-valuenow', String(next ?? Math.round(field()?.getBoundingClientRect().height ?? 0)))
        return next
      }
      const onDown = (down: PointerEvent) => {
        const start = field()?.getBoundingClientRect().height
        if (start === undefined) return
        down.preventDefault()
        let last: number | null = null
        const onMove = (move: PointerEvent) => {
          last = set(start + (down.clientY - move.clientY))
        }
        const onUp = () => {
          globalThis.removeEventListener('pointermove', onMove)
          globalThis.removeEventListener('pointerup', onUp)
          if (last !== null) store.write(last)
        }
        globalThis.addEventListener('pointermove', onMove)
        globalThis.addEventListener('pointerup', onUp)
      }
      const onReset = () => store.write(set(null))
      const onKey = (key: KeyboardEvent) => {
        if (key.key === 'Home') {
          key.preventDefault()
          onReset()
          return
        }
        if (key.key !== 'ArrowUp' && key.key !== 'ArrowDown') return
        const now = field()?.getBoundingClientRect().height
        if (now === undefined) return
        key.preventDefault()
        store.write(set(now + (key.key === 'ArrowUp' ? keyStep : -keyStep)))
      }
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          handle.addEventListener('pointerdown', onDown)
          handle.addEventListener('dblclick', onReset)
          handle.addEventListener('keydown', onKey)
          handle.setAttribute('data-drag', 'ready')
        }),
        () =>
          Effect.sync(() => {
            handle.removeEventListener('pointerdown', onDown)
            handle.removeEventListener('dblclick', onReset)
            handle.removeEventListener('keydown', onKey)
          }),
      )
      return yield* Effect.never
    }),
  ),
)

export class ComposerHeight {
  static readonly clamp = clamp
  static readonly resize = ResizeComposer
}
