import { Effect } from 'effect'
import { layoutPresetsGet, layoutPresetsList, layoutPresetsSave } from './contracts.ts'
import type { LayoutDocument } from './layout/document.ts'
import { describe, type Invoke } from './store.ts'

/** `docklayout.presets.*` for `kernelStore`, loaded on the first use of a preset (the group menu opening). */
export class PresetCalls {
  static readonly list = (invoke: Invoke) =>
    invoke(layoutPresetsList, {}).pipe(
      Effect.map(result => result.presets),
      Effect.mapError(error => `Presets are unavailable: ${describe(error)}. Open the menu again to retry.`),
    )

  static readonly get = (invoke: Invoke, name: string) =>
    invoke(layoutPresetsGet, { name }).pipe(
      Effect.map(preset => preset.document),
      Effect.mapError(error => `The layout ${name} was not applied: ${describe(error)}. Your arrangement is unchanged.`),
    )

  static readonly save = (invoke: Invoke, name: string, document: LayoutDocument) =>
    invoke(layoutPresetsSave, { name, document }).pipe(
      Effect.asVoid,
      Effect.mapError(error => `The layout was not saved as ${name}: ${describe(error)}. Try another name.`),
    )
}
