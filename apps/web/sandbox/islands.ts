import type { Component } from '@effect/ui'
import type { Schema } from 'effect'
import type { IslandEvents } from '../src/web/effect-ui/island.ts'
import type { KernelClient } from '../src/web/kernel-client.ts'

/**
 * The viewer's one hand-written map: each scene-viewed plugin to the island its `plugins/<id>/ui/scenes.ts` declares
 * against (`plans/sandbox.md` §5B). A scene is data, so it never names the component — discovery must stay Node-safe
 * and hold no DOM — and the component only loads in the page, through this map, when a person opens a scene.
 *
 * A plugin whose scenes exist but are absent here renders the scene's data and says its UI is not wired into the
 * viewer: an unfinished registration, never a blank page.
 */
export interface SceneIsland {
  /** The component and the events schema of the island (`effect-ui/island.ts`), loaded when a person opens a scene. */
  readonly load: () => Promise<{
    readonly component: Component.Mountable<{}, IslandEvents, KernelClient, never>
    readonly events: Schema.Codec<IslandEvents>
  }>
  /** The params the view reads, `{}` for a view that names none. */
  readonly props: Readonly<Record<string, string>>
}

/** The islands the viewer draws, by plugin: a plugin it does not draw yet has no entry, and its scenes say so. */
const drawn = {
  health: {
    props: {},
    load: () => import('../src/web/views/islands/health-component.ts').then(module => ({ component: module.Health, events: module.HealthEvents })),
  },
}

/**
 * The island for a plugin's scenes, or `undefined` for a plugin the viewer does not draw yet. A plugin it does not draw has
 * no entry in this map, which reads `undefined` for any id — what the viewer says in place of a blank frame.
 */
export const sceneIsland = (plugin: string): SceneIsland | undefined => {
  // SAFETY: `in` checked the id against the map's own keys, so reading that key is one of its entries.
  const id: keyof typeof drawn | undefined = plugin in drawn ? (plugin as keyof typeof drawn) : undefined
  return id === undefined ? undefined : drawn[id]
}
