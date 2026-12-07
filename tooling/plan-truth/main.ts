#!/usr/bin/env node
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, Path } from 'effect'
import { PlanTruth } from './plan-truth.ts'

/**
 * `node --run plans:truth`: plan rows marked not started (`open`, `○`) that name a test file or an operation id main
 * already has, and decision ids used twice in one plan. Warnings only, exit 0: the lead reads the list and decides;
 * nothing here rewrites a plan.
 */
const program = Effect.gen(function* () {
  const path = yield* Path.Path
  const root = path.resolve(import.meta.dirname, '../..')
  const found = yield* PlanTruth.check(root)
  for (const suspect of found.suspects) yield* Console.log(PlanTruth.render(suspect))
  for (const duplicate of found.duplicates) yield* Console.log(PlanTruth.renderDuplicate(duplicate))
  const total = found.suspects.length + found.duplicates.length
  if (total === 0) return yield* Console.log('plans: no suspect not-started row and no duplicate decision id')
  yield* Console.log(
    `\nplans: ${found.suspects.length} not-started claim(s), ${found.duplicates.length} duplicate decision id(s) to check by hand (warnings, not a gate)`,
  )
})

NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)))
