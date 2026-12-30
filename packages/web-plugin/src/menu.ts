import { Component, Mount, UiSchema, View } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Menu as UIKitMenu, MenuEvents, type MenuEvents as MenuEvent, MenuProps } from '@effect/ui-kit'
import { Effect, Queue, Schema, Stream } from 'effect'
import { KeyboardList } from './keyboard-list.ts'

/**
 * The shared menu wrapper around `@effect/ui-kit`'s Menu: every menu in the app opens with the focus inside it, returns
 * the focus to its trigger when it closes, and answers the shortcut keys its rows show (P Unpin thread, E Done, H
 * Snooze). The kit owns placement, the arrow keys, Home/End, typeahead, Enter and Escape; this adds what a menu opened
 * from an island's own state (not by a `MenuTrigger`) missed: a focus that lands once the popover is in the top layer,
 * the trigger's focus back on close, a shortcut key that runs its row's action instead of only highlighting the first row
 * with that initial, and a finger's press outside that only closes the menu.
 *
 * A trigger that loses its `data-menu-active` as the menu closes is found again by the `triggerId` the menu already
 * names, or the `anchor` id of a detached menu, so no caller needs a `data-final-focus` mark. A submenu is left to the
 * kit: opening one by hover must not take the focus from the parent menu.
 */

const MenuShortcut = Schema.Struct({ key: Schema.String, value: Schema.String })
const MenuPress = Schema.Struct({ value: Schema.String })

const popoverOpen = (element: HTMLElement): boolean => {
  if (!element.matches('[popover]')) return true
  try {
    return element.matches(':popover-open')
  } catch {
    return true
  }
}

/**
 * A finger's press outside an open menu closes it and does nothing else. The kit closes on that press's click and lets
 * the click go on, so the row under the finger opened too: a finger covers what it presses, and a phone's menu lies over
 * the rows. The click is ended after the kit has heard it. A mouse keeps its press: it shows what it points at.
 */
const endTouchOutside = (view: Window, triggerOf: () => HTMLElement | null, signal: AbortSignal) => {
  let outside = false
  const isOutside = (target: EventTarget | null) =>
    target instanceof Element && target.closest('[data-menu-popup]') === null && triggerOf()?.contains(target) !== true
  view.addEventListener(
    'pointerdown',
    event => {
      outside = event.pointerType === 'touch' && event.isPrimary && isOutside(event.target)
    },
    { capture: true, signal },
  )
  view.addEventListener(
    'click',
    event => {
      if (!outside) return
      outside = false
      if (!isOutside(event.target)) return
      event.preventDefault()
      // The kit listens on the document, which the click reaches next: a listener added now runs after the kit's.
      view.document.addEventListener('click', last => last.stopPropagation(), { capture: true, once: true })
    },
    { capture: true, signal },
  )
}

/**
 * Focuses the menu popup once its popover is shown, and while that first focus lands brings it back when focus is lost
 * (nothing, the body, or the menu's own trigger). Once the popup has held the focus, another focused element is
 * somebody's choice and the watch stops. Listens on the window for the menu's shortcut keys (before the kit's typeahead
 * sees them), and on close hands the focus back to the trigger only when nothing else took it.
 */
const MenuKeyboard = Mount.makeStream(
  'MenuKeyboard',
  {
    args: {
      triggerId: Schema.NullOr(Schema.String),
      shortcuts: Schema.Array(MenuShortcut),
      restoreFocus: Schema.Boolean,
    },
  },
  (node: HTMLElement, initial, changes) =>
    Stream.callback<typeof MenuPress.Type>(queue =>
      Effect.gen(function* () {
        let current = initial
        const document = node.ownerDocument
        const view = document.defaultView
        const popupOf = () => node.querySelector<HTMLElement>('[data-menu-popup]') ?? node
        let cancelScheduled: (() => void) | undefined
        // Once the popup held the focus, only a lost focus (nothing, the body, the trigger) is brought back; a field
        // someone focused instead is their choice, and stopping lets a picked row focus its panel at once.
        let held = false
        const cancelFrame = () => {
          cancelScheduled?.()
          cancelScheduled = undefined
        }
        const schedule = (run: () => void) => {
          cancelFrame()
          if (view?.requestAnimationFrame !== undefined) {
            const id = view.requestAnimationFrame(() => {
              cancelScheduled = undefined
              run()
            })
            cancelScheduled = () => view.cancelAnimationFrame(id)
            return
          }
          const id = globalThis.setTimeout(() => {
            cancelScheduled = undefined
            run()
          }, 0)
          cancelScheduled = () => globalThis.clearTimeout(id)
        }
        const focusPopup = (remaining: number) => {
          if (!node.isConnected || remaining < 0) return
          const popup = popupOf()
          if (!popup.isConnected || popup.hasAttribute('data-closed')) {
            if (remaining > 0) schedule(() => focusPopup(remaining - 1))
            return
          }
          const active = document.activeElement
          if (active !== null && popup.contains(active)) {
            held = true
            // Keep watching a moment: a late close-restore or a redraw must not leave the focus on the trigger.
            if (remaining > 0) schedule(() => focusPopup(remaining - 1))
            return
          }
          const trigger = current.triggerId === null ? null : document.getElementById(current.triggerId)
          const lost = active === null || active === document.body || active === trigger
          if (held && !lost) return
          if (!popoverOpen(popup.closest<HTMLElement>('[popover]') ?? popup)) {
            if (remaining > 0) schedule(() => focusPopup(remaining - 1))
            return
          }
          popup.focus({ preventScroll: true })
          held = true
          KeyboardList.reveal(popup)
          if (remaining > 0) schedule(() => focusPopup(remaining - 1))
        }
        const restore = () => {
          if (!current.restoreFocus) return
          const triggerId = initial.triggerId ?? current.triggerId
          const trigger = triggerId === null ? null : document.getElementById(triggerId)
          const popup = popupOf()
          // A stale restore from the closed menu must not take the focus from a menu already reopened.
          if (popup.isConnected && !popup.hasAttribute('data-closed')) return
          const active = document.activeElement
          const lost = active === null || active === document.body || active === popup || popup.contains(active) || !active.isConnected
          if (!lost || trigger === null || !trigger.isConnected) return
          trigger.focus({ preventScroll: true })
        }
        const onKeyDown = (event: KeyboardEvent) => {
          if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return
          if (event.key.length !== 1) return
          const key = event.key.toLowerCase()
          const match = current.shortcuts.find(entry => entry.key === key)
          if (match === undefined) return
          event.preventDefault()
          event.stopPropagation()
          const item = [...node.querySelectorAll<HTMLElement>('[data-menu-item]')].find(element => element.getAttribute('data-menu-item') === match.value)
          if (item !== undefined) item.click()
          else Queue.offerUnsafe(queue, { value: match.value })
        }
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            if (view !== null) view.addEventListener('keydown', onKeyDown, true)
            else document.addEventListener('keydown', onKeyDown, true)
            node.setAttribute('data-menu-keys', 'ready')
            const presses = new AbortController()
            const triggerOf = () => (current.triggerId === null ? null : document.getElementById(current.triggerId))
            if (view !== null) endTouchOutside(view, triggerOf, presses.signal)
            schedule(() => focusPopup(60))
            return () => {
              presses.abort()
              cancelFrame()
              node.removeAttribute('data-menu-keys')
              if (view !== null) view.removeEventListener('keydown', onKeyDown, true)
              else document.removeEventListener('keydown', onKeyDown, true)
              if (current.restoreFocus) schedule(restore)
            }
          }),
          cleanup => Effect.sync(cleanup),
        )
        yield* Effect.forkScoped(
          Stream.runForEach(changes, next =>
            Effect.sync(() => {
              current = next
            }),
          ),
        )
        yield* Effect.never
      }),
    ),
)

/**
 * A headless child whose part attaches the keyboard mount inside its own layer: a scene test tracks only the mounts its
 * own component puts on an element, so the menu's focus listener stays out of every view test's acknowledgements.
 */
const MenuKeysProps = Schema.Struct({
  active: Schema.Boolean,
  triggerId: Schema.NullOr(Schema.String),
  shortcuts: Schema.Array(MenuShortcut),
  restoreFocus: Schema.Boolean,
})
const MenuKeysMessage = UiSchema.TaggedEnum({ Pressed: { value: Schema.String } })
const MenuKeysEvents = UiSchema.TaggedEnum({ Pressed: { value: Schema.String } })
const MenuKeysDef = Html.component({ name: 'MenuKeys', props: MenuKeysProps, model: Schema.Null, message: MenuKeysMessage, events: MenuKeysEvents })
const MenuKeys = MenuKeysDef.make({
  init: () => null,
  update: { Pressed: ($, { value }) => $.emit(MenuKeysEvents.Pressed({ value })) },
  parts: p => {
    const mount = p.props.active
      ? MenuKeyboard({ triggerId: p.props.triggerId, shortcuts: p.props.shortcuts, restoreFocus: p.props.restoreFocus }).pipe(
          Mount.map(press => MenuKeysMessage.Pressed({ value: press.value })),
        )
      : undefined
    const part = p.part('div', builder => (mount === undefined ? builder : builder.onMount(mount)))
    return {
      keyboard: View.wrapPart(part, <B extends View.PartTarget<'div'>>(element: B): ReturnType<B['attr']> => part(element)),
    }
  },
})

/** The parts of a menu, for a view that annotates its callback. */
export type MenuParts = Component.Headless.Parts<typeof UIKitMenu>
type UIKitMenuProps = typeof MenuProps.Type
type MenuChildOptions<Msg> = View.Child.Options<UIKitMenuProps, MenuEvent, NoInfer<Msg>>

/** The options of a menu: the kit's child options, with the view, and the keys its rows show mapped to their values. */
export type MenuOptions<Msg, RV = never> = Omit<MenuChildOptions<Msg>, 'view'> & {
  readonly view: (parts: MenuParts) => View.Content<NoInfer<Msg>, RV>
  /** `{ p: 'unpin', e: 'done', h: 'snooze-hour' }`: a pressed key runs the row whose value it names. */
  readonly shortcuts?: Readonly<Record<string, string>> | undefined
}

export const Menu = <Msg, RV = never>(h: View.HelperBase<Msg, unknown>, options: MenuOptions<Msg, RV>): View.Child<Msg, RV> => {
  const { shortcuts = {}, view, ...rest } = options
  const props = options.props
  const pick = (value: string): Msg | undefined => {
    const onEmit = options.onEmit
    if (onEmit === undefined) return undefined
    const event = MenuEvents.Picked({ value })
    if (typeof onEmit === 'function') return onEmit(event) ?? undefined
    return onEmit.Picked(event) ?? undefined
  }
  const entries = Object.entries(shortcuts)
    .map(([key, value]) => ({ key: key.toLowerCase(), value }))
    .sort((left, right) => left.key.localeCompare(right.key))
  const triggerId = props.triggerId ?? (typeof props.anchor === 'string' ? props.anchor : null)
  const nested = props.parentItem !== undefined
  return MenuKeys(h, {
    key: options.key === undefined ? 'menu-keys' : `menu-keys:${options.key}`,
    props: { active: props.open && !nested, triggerId, shortcuts: entries, restoreFocus: props.finalFocus !== false },
    onEmit: event => pick(event.value),
    view: keys =>
      UIKitMenu(h, {
        ...rest,
        view: parts => {
          const positioner = View.wrapPart(parts.positioner, <B extends View.PartTarget<'div'>>(element: B): ReturnType<B['attr']> =>
            keys.keyboard(parts.positioner(element)),
          )
          return view({ ...parts, positioner })
        },
      }),
  })
}
