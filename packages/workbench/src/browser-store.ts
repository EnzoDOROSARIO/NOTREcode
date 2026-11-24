import { Effect, Schema } from 'effect'
import { WorkbenchDocument } from './layout/document.ts'
import { describe, type WorkbenchStoreShape } from './store.ts'

/** The layout in `localStorage`, for a page without a kernel (the package demo). */
const encode = Schema.encodeEffect(Schema.fromJsonString(WorkbenchDocument))
const parse = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))

export const browserStore = (options: { readonly key: string; readonly storage: Pick<Storage, 'getItem' | 'setItem'> }): WorkbenchStoreShape => ({
  load: Effect.gen(function* () {
    const text = options.storage.getItem(options.key)
    if (text === null) return null
    const { Documents } = yield* Effect.promise(() => import('./layout/migrate.ts'))
    return yield* parse(text).pipe(Effect.flatMap(Documents.decodeDocument))
  }).pipe(Effect.mapError(error => `${describe(error)} Showing the default layout.`)),
  save: document =>
    encode(document).pipe(
      Effect.flatMap(text => Effect.try({ try: () => options.storage.setItem(options.key, text), catch: describe })),
      Effect.mapError(error => `The layout was not saved: ${describe(error)}.`),
    ),
})
