/**
 * The kit parts a plugin module draws with (`PluginModuleEffectUi.kit`), named from the kit's barrel: the dev server
 * serves that barrel prebundled, and a build keeps only the parts named here, so the page loads one copy of Effect UI
 * and none of the kit's other parts.
 */
export { Popover } from '@effect/ui-kit'
