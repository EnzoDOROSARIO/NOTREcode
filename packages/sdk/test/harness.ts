import type { SerializedTurn } from '@notrecode/models'
import { Effect, FileSystem, Path, type Schema } from 'effect'
import type { NotrecodeClient } from '../src/index.ts'

/** A fresh installation home under a scoped temp directory. */
export const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-sdk-' })
  const home = path.join(root, 'home')
  yield* fs.makeDirectory(home, { recursive: true })

  return {
    home,
    writeInstallation: (config: Schema.Json) => fs.writeFileString(path.join(home, 'config.json'), JSON.stringify(config)),
  }
})

/** A Promise call as an Effect whose failure is the value the Promise rejected with. */
export const attempt = <A>(call: () => Promise<A>) => Effect.tryPromise({ try: call, catch: error => error })

/** Closes the client when the test's scope closes. */
export const scoped = (open: () => NotrecodeClient) => Effect.acquireRelease(Effect.sync(open), client => Effect.promise(() => client.close()))

/** One reply that streams in two text deltas. */
export const greeting: ReadonlyArray<SerializedTurn> = [{ text: ['Hello ', 'from the agent.'], usage: { inputTokens: 10, outputTokens: 4 } }]
