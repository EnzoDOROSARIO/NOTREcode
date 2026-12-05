#!/usr/bin/env node
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Stdio } from 'effect'
import { LoadSensitive } from './load-sensitive.ts'

/**
 * `node tooling/vitest/load-sensitive-main.ts [--threshold N] [--json] <log>…`: the tests whose failures follow machine
 * load, read from the stderr of any number of Vitest runs (a CI log, a `test:remote` transcript, `2> run.log`). Reads
 * only the files named; with none it says how to get one.
 */
const usage =
  'Usage: node tooling/vitest/load-sensitive-main.ts [--threshold 1] [--json] <log>…\nSave a run’s stderr first: `pnpm exec vitest run <paths> 2> run.log`.'

const program = Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio
  const fs = yield* FileSystem.FileSystem
  const args = yield* stdio.args
  const at = args.indexOf('--threshold')
  const threshold = at === -1 ? 1 : Number(args[at + 1])
  const files = args.filter((arg, index) => !arg.startsWith('--') && (at === -1 || index !== at + 1))
  if (files.length === 0 || !Number.isFinite(threshold) || threshold <= 0) return yield* Console.error(usage)
  const logs = yield* Effect.forEach(files, file => fs.readFileString(file))
  const report = LoadSensitive.report({ logs, threshold })
  yield* Console.log(args.includes('--json') ? JSON.stringify(report, null, 2) : LoadSensitive.describe(report))
})

NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)))
