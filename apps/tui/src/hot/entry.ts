import { step } from '../app/loop.ts'
import { MODEL_VERSION } from '../app/model-version.ts'
import { view } from '../app/view.ts'
import { publish, type Published } from './channel.ts'

/**
 * The code `notre tui --hot` serves, as one module set: an accepted save of this file or of anything it imports re-evaluates
 * it against the same runner, and the loop gets the result as one more candidate while the old code keeps serving. The
 * swap, its validation and the revert on a defect stay in `hot/swap.ts` and `runtime.ts`: Vite disposes a module before
 * importing its replacement and cannot roll back, so the make-before-break guarantee is not its to give.
 */
export const candidate = (): Published => ({ step, view, modelVersion: MODEL_VERSION })

/** The one call this module makes on Vite's server-side `import.meta.hot`, whose `vite/client` types the bundle lacks. */
interface HotContext {
  readonly accept: (onUpdate: (updated: { readonly candidate: () => Published } | undefined) => void) => void
}

declare global {
  interface ImportMeta {
    readonly hot?: HotContext
  }
}

// Written out, never reached through a variable: Vite decides a module accepts its own updates by finding this call in it.
if (import.meta.hot !== undefined) {
  import.meta.hot.accept(updated => {
    if (updated !== undefined) publish(updated.candidate())
  })
}
