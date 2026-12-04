import { Component } from '@effect/ui'
import type { Html } from '@effect/ui/html'
import { resolveSlot, slotItemKey } from '@maocode/docklayout'
import { IslandEvents, IslandParams } from '@maocode/web-plugin'
import { Effect, Layer, Option, Queue, Schema, Stream } from 'effect'
import { pageRegistry as registry } from '../shell/page-registry.ts'

/**
 * A named slot drawn by an Effect UI view (`timeline.card:<tool>`, `timeline.tool.meta`, `timeline.turn.footer`): each
 * contributed item, in its declared order, is the body the page's registry loaded for it, drawn as a child of the view
 * (a second root inside the first would never get its clicks), with the slot input handed over as `IslandParams`.
 */

class SlotItemGone extends Error {
  override readonly name = 'SlotItemGone'
}

/** The page registry's version on every registration: a view drawing slots redraws as plugin UI arrives after its first frame. */
export const registryVersions = Stream.callback<number>(queue =>
  Effect.gen(function* () {
    yield* Effect.acquireRelease(
      Effect.sync(() => registry.subscribe(() => Queue.offerUnsafe(queue, registry.version()))),
      unsubscribe => Effect.sync(unsubscribe),
    )
    return yield* Effect.never
  }),
)

/** What an item emits, decoded once: the host acts on the events it knows and drops the rest. */
const decodeEvent = Schema.decodeUnknownOption(IslandEvents)

/** One lazy child per item and input: the component loads once, and its input is its own. */
const children = new Map<string, ReturnType<typeof childOf>>()

/**
 * A load that failed (the connection dropped while the chunk was fetched) forgets its child, so the next draw (the
 * registry registers the page's plugin UI again once reconnected) loads it again instead of keeping the failure.
 */
const childOf = (key: string, slot: string, id: string, params: Readonly<Record<string, string>>) =>
  Component.lazy(`Slot:${id}`, () =>
    registry.load(slotItemKey({ slot, id })).then(
      body => {
        if (body === undefined) throw new SlotItemGone(id)
        return body.component.pipe(Component.provide([Layer.succeed(IslandParams, IslandParams.of(params))]))
      },
      (error: unknown) => {
        children.delete(key)
        throw error
      },
    ),
  )

const cachedChild = (slot: string, id: string, params: Readonly<Record<string, string>>) => {
  const key = `${slot}\u0000${id}\u0000${JSON.stringify(params)}`
  const known = children.get(key)
  if (known !== undefined) return known
  const made = childOf(key, slot, id, params)
  children.set(key, made)
  return made
}

/**
 * The items contributed to `slot`, one keyed host and child each: two rows never share a child, nor its state. `inline`
 * hosts them in a `span`, inside a line of text (`markdown.inline:<scheme>`); `onEmit` takes what an item asks its host
 * for (open a panel), which a slot without it drops.
 */
export const slotItems = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly slot: string
    readonly params: Readonly<Record<string, string>>
    readonly key: string
    readonly inline?: boolean
    readonly onEmit?: (event: IslandEvents) => Msg | undefined
  },
) => {
  const onEmit = options.onEmit
  return resolveSlot(registry.slotItems(options.slot)).ordered.map(item =>
    (options.inline === true ? h.span : h.div)
      .key(`${options.key}:${item.id}`)
      .attr('data-slot-item', item.id)
      .children(
        cachedChild(
          options.slot,
          item.id,
          options.params,
        )(h, {
          key: `${options.key}:${item.id}`,
          props: {},
          // What an item emits is decoded before the host sees it: an event it does not know is dropped.
          onEmit: onEmit === undefined ? undefined : event => decodeEvent(event).pipe(Option.map(onEmit), Option.getOrUndefined),
          fallback: result => (result._tag === 'Failure' ? h.span.children(`${item.id} could not load: reload the page, or update the plugin.`) : h.span),
        }),
      ),
  )
}
