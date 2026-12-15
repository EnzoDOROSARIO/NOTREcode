import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { PortablePlatform } from '@notrecode/host/portable-platform'
import { Console, Effect, FileSystem, Path, Schema } from 'effect'
import { Toolchain } from '../../plugins/toolchain/src/toolchain.ts'
import { pinDrift } from './check.ts'

/**
 * `node tooling/toolchain-pin/main.ts` (part of `pnpm run lint`): fails when the jj release CI installs
 * (`.github/workflows/ci.yml`) and the jj floor `Toolchain.requirements` holds disagree, in either direction. Neither
 * file is generated and neither is this check's to edit: it names the file that has to move and the version to put
 * there.
 */
class JjPinDrift extends Schema.TaggedError<JjPinDrift>()('JjPinDrift', { message: Schema.String, hint: Schema.String }) {}

const workflowFile = '.github/workflows/ci.yml'

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = path.resolve(import.meta.dirname, '../..')
  const drift = pinDrift({ workflow: yield* fs.readFileString(path.join(root, workflowFile)), requirements: Toolchain.requirements })
  if (drift.length === 0) return yield* Console.log(`jj: CI installs the release Toolchain.requirements floors, ${workflowFile} pins it.`)
  for (const item of drift) yield* Console.error(`drift: ${item.problem}\n  fix: ${item.fix}`)
  return yield* new JjPinDrift({
    message: `${drift.length} disagreement(s) between ${workflowFile} and the jj floor in plugins/toolchain/src/toolchain.ts.`,
    hint: 'Change the file each line names: raise JJ_VERSION in the workflow to the floor, or lower the floor with the tests it names. Do not delete the pin.',
  })
})

if (import.meta.main) program.pipe(Effect.provide(PortablePlatform.layer(NodeServices.layer)), NodeRuntime.runMain)
