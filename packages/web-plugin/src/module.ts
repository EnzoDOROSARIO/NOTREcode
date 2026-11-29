/**
 * The Effect UI half of the plugin UI API v2 (`plans/work/effect-ui-module-v2.md`): what a `Module` body that declares
 * `version: 2` draws with, instead of the Foldkit `hosted` body a v1 page hosts. The namespaces come from the page that
 * imports the module, so a module bundles neither framework.
 */
import type { IslandParams } from './island.ts'

export interface PluginModuleEffectUi {
  /** `@effect/ui`: `Component`, `Command`, `UiSchema`, the message and event unions a component is made of. */
  readonly ui: typeof import('@effect/ui')
  /** `@effect/ui/html`: `Html`, which builds the component and draws its view. */
  readonly html: typeof import('@effect/ui/html')
  /**
   * The page's `IslandParams` service: a slot item's input or a panel's params, as text (`{ threadId, callId }`). A
   * module holds no import of its own, so it reads them through this tag in a Command (`api.params.useSync(params => …)`).
   */
  readonly params: typeof IslandParams
}

/**
 * What a v2 module receives on top of the v1 API: the version it may rely on, and the namespaces it draws with. A module
 * built for both hosts asks `api.version === 2` first and answers `api.hosted({...})` on a page without it.
 */
export interface PluginModuleApiV2 extends PluginModuleEffectUi {
  readonly version: 2
}
