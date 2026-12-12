#!/usr/bin/env node
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Path, Schema, Stdio } from 'effect'
import { contractLoadersFile, contractLoadersOf } from './generate.ts'

/**
 * `node tooling/plugin-contracts/main.ts [<root>] [--check]`: writes `apps/cli/src/contract-loaders.gen.ts`, the table
 * `notre ops` lists. `generate.ts` holds the rows and the rules a row must satisfy; this is the command `regen` runs.
 */

const usage = `node tooling/plugin-contracts/main.ts [<root>] [--check]

Writes apps/cli/src/contract-loaders.gen.ts: one lazy row per plugin contract module notre ops lists.
--check  exit non-zero when the file on disk is not what this generator writes`

class ContractTableStale extends Schema.TaggedError<ContractTableStale>()('ContractTableStale', { message: Schema.String }) {}

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const argv = (yield* (yield* Stdio.Stdio).args).filter(argument => argument !== '')
  const root = path.resolve(argv.find(argument => argument !== '--check') ?? path.join(import.meta.dirname, '../..'))
  const check = argv.includes('--check')
  const unknown = argv.filter(argument => argument !== '--check' && !argument.startsWith('/'))
  if (unknown.length > 0) return yield* Console.error(`${usage}\n\nunknown argument ${unknown.join(' ')}`)

  const text = yield* contractLoadersOf(root)
  const file = path.join(root, contractLoadersFile)
  const current = (yield* fs.exists(file)) ? yield* fs.readFileString(file) : undefined
  if (current === text) return yield* Console.log(`${contractLoadersFile}: current`)
  if (check)
    return yield* new ContractTableStale({
      message: `${contractLoadersFile} is stale: run node --run regen -- --only plugin-contracts`,
    })
  yield* fs.writeFileString(file, text)
  yield* Console.log(`${contractLoadersFile}: wrote the contract table`)
}).pipe(
  Effect.catchTag('ContractRowRejected', rejected =>
    Effect.gen(function* () {
      yield* Console.error(`${rejected.message}\n${rejected.hint}`)
      return yield* Effect.fail(rejected)
    }),
  ),
)

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
