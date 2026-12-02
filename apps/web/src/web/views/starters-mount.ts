import { Mount } from '@effect/ui'
import { Effect, Stream } from 'effect'

/** What the empty thread's starter tasks report: the tasks read, or the one picked. */
export type StarterOut =
  | { readonly _tag: 'Received'; readonly tasks: ReadonlyArray<{ readonly id: string; readonly title: string; readonly prompt: string }> }
  | { readonly _tag: 'Selected'; readonly id: string }

/** The empty thread's starter tasks above the composer card (`starter-tasks.ts`, loaded with this mount). */
export const Starters = Mount.makeStream('ComposerStarters', { args: {} }, (element: Element) =>
  Stream.unwrap(
    Effect.promise(() => import('./starter-tasks.ts')).pipe(
      Effect.map(starter =>
        starter.tasks<StarterOut>({
          element,
          received: ({ tasks }) => ({ _tag: 'Received', tasks }),
          selected: ({ id }) => ({ _tag: 'Selected', id }),
        }),
      ),
    ),
  ),
)
