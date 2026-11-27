import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect } from 'effect'
import { serveSandbox } from './serve.ts'

/**
 * `pnpm run sandbox` (`plans/sandbox.md` §4.5): the standalone viewer of every declared scene, built in memory and served
 * on a free loopback port. Its module graph starts here and ends in the viewer, never in `apps/web`: the production build
 * (`apps/web/src/build.ts`) does not read this directory, and `apps/web/test/scenes-production.test.ts` proves no chunk
 * holds it. Nothing connects to a kernel: a scene answers from its fixtures through the fake kernel.
 */

const program = Effect.gen(function* () {
  const pages = yield* Effect.scoped(serveSandbox())
  yield* Console.log(`ui scenes viewer: ${pages.url}`)
  yield* Console.log(`${pages.files.length} file(s): ${pages.files.map(file => file.fileName).join(', ')}`)
  yield* Effect.never
})

NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)))
