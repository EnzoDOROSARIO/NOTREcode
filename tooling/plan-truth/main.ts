#!/usr/bin/env node
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, Path } from 'effect'
import { PlanTruth } from './plan-truth.ts'

/**
 * `node --run plans:check`: plan rows marked not started (`open`, `○`) that name a test file or an operation id main
 * already has. Warnings only, exit 0: the lead reads the list and decides; nothing here rewrites a plan.
 */
const program = Effect.gen(function* () {
  const path = yield* Path.Path
  const root = path.resolve(import.meta.dirname, '../..')
  const suspects = yield* PlanTruth.check(root)
  if (suspects.length === 0) return yield* Console.log('plans: no not-started row names a test file or operation that exists')
  for (const suspect of suspects) yield* Console.log(PlanTruth.render(suspect))
  yield* Console.log(`\nplans: ${suspects.length} not-started claim(s) to check by hand (warnings, not a gate)`)
})

NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)))
