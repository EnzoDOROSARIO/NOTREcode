import type { OperationDef } from '@maocode/kernel'
import { Context, Effect } from 'effect'
import type { LayoutDocument } from './layout/document.ts'

/**
 * Where the layout reads and writes its layout. The shell provides `kernelStore` (the `docklayout.*`
 * operations over its kernel connection); `browserStore` keeps it in `localStorage` for a page without a kernel
 * (the package demo, `browser-store.ts`). Both import what they need on first use, so providing one at boot costs the entry chunk
 * nothing. Failures are recovery text, shown in the layout's notice line.
 */
export interface LayoutStoreShape {
  readonly load: Effect.Effect<LayoutDocument | null, string>
  readonly save: (document: LayoutDocument) => Effect.Effect<void, string>
  /** Named layouts shared by the user's devices; a store without them hides the menu's Layouts section. */
  readonly presets?: PresetStore
}

export interface PresetStore {
  readonly list: Effect.Effect<ReadonlyArray<{ readonly name: string; readonly panels: number }>, string>
  readonly get: (name: string) => Effect.Effect<LayoutDocument, string>
  readonly save: (name: string, document: LayoutDocument) => Effect.Effect<void, string>
}

export class LayoutStore extends Context.Service<LayoutStore, LayoutStoreShape>()('maocode/layout/LayoutStore') {}

/** A kernel call as the transport client (or the kernel itself) makes it. */
export type Invoke = <I, O, E>(operation: OperationDef<I, O, E, 'query' | 'mutation'>, input: I) => Effect.Effect<O, unknown>

export const describe = (error: unknown): string =>
  typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string' ? error.message : String(error)

const contracts = Effect.promise(() => import('./contracts.ts'))
const presetCalls = Effect.promise(() => import('./preset-calls.ts'))

export const kernelStore = (options: { readonly device: string; readonly invoke: Invoke }): LayoutStoreShape => ({
  load: contracts.pipe(
    Effect.flatMap(module => options.invoke(module.layoutGet, { device: options.device })),
    Effect.map(stored => stored.document),
    Effect.mapError(error => `${describe(error)}. Showing the default layout; your changes are saved again once the server answers.`),
  ),
  save: document =>
    contracts.pipe(
      Effect.flatMap(module => options.invoke(module.layoutSet, { device: options.device, document })),
      Effect.asVoid,
      Effect.mapError(error => `The layout was not saved: ${describe(error)}. It is saved again with your next change.`),
    ),
  presets: {
    list: presetCalls.pipe(Effect.flatMap(calls => calls.PresetCalls.list(options.invoke))),
    get: name => presetCalls.pipe(Effect.flatMap(calls => calls.PresetCalls.get(options.invoke, name))),
    save: (name, document) => presetCalls.pipe(Effect.flatMap(calls => calls.PresetCalls.save(options.invoke, name, document))),
  },
})
