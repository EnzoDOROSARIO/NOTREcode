import { Effect, FileSystem, Path } from 'effect'

export const stagedDist = <A, E, R>(options: { readonly out: string; readonly build: (staging: string) => Effect.Effect<A, E, R> }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const staging = path.join(options.out, 'dist.next')
    const dist = path.join(options.out, 'dist')
    yield* fs.remove(staging, { recursive: true, force: true })
    yield* fs.makeDirectory(staging, { recursive: true })
    const result = yield* options.build(staging).pipe(Effect.onError(() => fs.remove(staging, { recursive: true, force: true }).pipe(Effect.orDie)))
    yield* fs.remove(dist, { recursive: true, force: true })
    yield* fs.rename(staging, dist)

    return result
  })
