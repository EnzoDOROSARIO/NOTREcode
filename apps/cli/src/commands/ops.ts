import { makeKernel } from '@maocode/kernel'
import { Effect } from 'effect'
import { formats } from '../format.ts'
import { Output } from '../output.ts'
import { contractsPlugin } from '../registry.ts'

export interface OpsOptions {
  readonly json: boolean
}

/**
 * Lists the operation registry. Only the contracts plugin boots: no runtime profile, no SQLite, no model provider,
 * no tools and no agent loop. That is why this command is the startup benchmark.
 */
export const runOps = (options: OpsOptions) =>
  Effect.gen(function* () {
    const out = yield* Output
    const described = yield* Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* makeKernel([contractsPlugin])
        const operations = yield* kernel.operations
        return operations
          .map(operation => ({ id: operation.id, kind: operation.kind, description: operation.description ?? '' }))
          .sort((left, right) => left.id.localeCompare(right.id))
      }),
    )
    if (options.json) return yield* out.line(yield* formats.prettyJson(described))
    for (const operation of described) yield* out.line(`${operation.id}\t${operation.kind}\t${operation.description}`)
  })
