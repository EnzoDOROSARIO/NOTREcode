import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import { Console, Effect } from 'effect'
import { eagerGzip, measureWorkbench } from './bundle-size.ts'

/** `node packages/workbench/test/print-bundle-size.ts`: every chunk of the package build, raw and gzip, with its modules. */
const program = Effect.gen(function* () {
  const chunks = yield* measureWorkbench({ entry: `${import.meta.dirname}/bundle-entry.ts` })
  if (globalThis.process?.env.WORKBENCH_DUMP === '1') for (const chunk of chunks) yield* Console.log(`--- ${chunk.fileName}\n${chunk.code}`)
  for (const chunk of chunks)
    yield* Console.log(
      `${chunk.eager ? 'eager' : 'lazy '}  ${String(chunk.bytes).padStart(7)} B  ${String(chunk.gzipBytes).padStart(6)} B gz  ${chunk.modules.join(' ')}`,
    )
})

const withTotal = Effect.gen(function* () {
  yield* program
  const chunks = yield* measureWorkbench({ entry: `${import.meta.dirname}/bundle-entry.ts` })
  yield* Console.log(`eager, gzipped together: ${yield* eagerGzip(chunks)} B`)
})

NodeRuntime.runMain(withTotal)
