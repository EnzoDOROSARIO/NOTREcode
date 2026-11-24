import type { Bundle } from 'foldkit-bundle'
import type { WorkbenchDocument } from './layout/document.ts'
import type { Message, Model, ViewInputs } from './model.ts'
import type { Registry } from './registry.ts'
import type { WorkbenchStore } from './store.ts'
import { makeUpdate } from './update.ts'
import { makeView } from './view.ts'

/**
 * The workbench's lazy half: the layout operations, the gesture machine (XState), the drop targets and the full
 * view. `makeWorkbench` imports this module on the bundle's first Message, which arrives right after boot when the
 * saved layout is read, so the first paint never waits for it.
 */
export const makeBody = <R>(options: {
  readonly registry: Registry<R>
  readonly defaultDocument: () => WorkbenchDocument
}): Bundle.Body<Model, Message, void, never, R | WorkbenchStore, ViewInputs> => ({
  update: makeUpdate(options),
  view: makeView(options.registry),
})
