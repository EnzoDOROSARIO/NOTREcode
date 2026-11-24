import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import { Console, Effect } from 'effect'
import { createServer } from 'vite'
import { demoViteConfig } from './vite.ts'

/** `node packages/docklayout/test/demo/serve.ts`: the demo page on a Vite dev server; prints one READY line. */
const program = Effect.gen(function* () {
  const server = yield* Effect.acquireRelease(
    Effect.promise(async () => {
      const created = await createServer({ ...demoViteConfig(import.meta.dirname), server: { host: '127.0.0.1', port: 5199 } })
      await created.listen()
      return created
    }),
    created => Effect.promise(() => created.close()),
  )
  yield* Console.log(`READY ${JSON.stringify({ url: server.resolvedUrls?.local[0] ?? '' })}`)
  return yield* Effect.never
})

NodeRuntime.runMain(Effect.scoped(program))
