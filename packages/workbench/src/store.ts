import type { OperationDef } from '@maocode/kernel'
import { Context, Effect } from 'effect'
import type { WorkbenchDocument } from './layout/document.ts'

/**
 * Where the workbench reads and writes its layout. The shell provides `kernelStore` (the `workbench.layout.*`
 * operations over its kernel connection); `browserStore` keeps it in `localStorage` for a page without a kernel
 * (the package demo, `browser-store.ts`). Both import what they need on first use, so providing one at boot costs the entry chunk
 * nothing. Failures are recovery text, shown in the workbench's notice line.
 */
export interface WorkbenchStoreShape {
  readonly load: Effect.Effect<WorkbenchDocument | null, string>
  readonly save: (document: WorkbenchDocument) => Effect.Effect<void, string>
}

export class WorkbenchStore extends Context.Service<WorkbenchStore, WorkbenchStoreShape>()('maocode/workbench/WorkbenchStore') {}

/** A kernel call as the transport client (or the kernel itself) makes it. */
export type Invoke = <I, O, E>(operation: OperationDef<I, O, E, 'query' | 'mutation'>, input: I) => Effect.Effect<O, unknown>

export const describe = (error: unknown): string =>
  typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string' ? error.message : String(error)

const contracts = Effect.promise(() => import('./contracts.ts'))

export const kernelStore = (options: { readonly device: string; readonly invoke: Invoke }): WorkbenchStoreShape => ({
  load: contracts.pipe(
    Effect.flatMap(module => options.invoke(module.workbenchLayoutGet, { device: options.device })),
    Effect.map(stored => stored.document),
    Effect.mapError(error => `${describe(error)}. Showing the default layout; your changes are saved again once the server answers.`),
  ),
  save: document =>
    contracts.pipe(
      Effect.flatMap(module => options.invoke(module.workbenchLayoutSet, { device: options.device, document })),
      Effect.asVoid,
      Effect.mapError(error => `The layout was not saved: ${describe(error)}. It is saved again with your next change.`),
    ),
})
