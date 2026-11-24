import { NodeRuntime, NodeServices } from '@effect/platform-node'
import { Console, Effect, Path, Schema, Stdio } from 'effect'
import { WorkspaceGraph } from './cycles.ts'

/**
 * `node tooling/workspace-cycles/main.ts [root]` (part of `pnpm run lint`): fails when the workspace packages'
 * dependency graph has a cycle. Dependencies and devDependencies count alike, as pnpm links and orders them.
 */

class WorkspaceCycles extends Schema.TaggedError<WorkspaceCycles>()('WorkspaceCycles', { message: Schema.String, hint: Schema.String }) {}

const program = Effect.gen(function* () {
  const path = yield* Path.Path
  const argument = (yield* (yield* Stdio.Stdio).args)[0]
  const root = argument === undefined ? path.resolve(import.meta.dirname, '../..') : path.resolve(argument)
  const manifests = yield* WorkspaceGraph.load(root)
  const cycles = WorkspaceGraph.cycles(WorkspaceGraph.edges(manifests))
  if (cycles.length === 0) return yield* Console.log(`No dependency cycle across ${manifests.length} workspace packages.`)
  for (const cycle of cycles) yield* Console.error(`cycle: ${WorkspaceGraph.describe(cycle)}`)
  return yield* new WorkspaceCycles({
    message: `${cycles.length} workspace dependency cycle(s).`,
    hint: 'Depend on the other package’s schema-only `contracts` entry or invoke its operation through the kernel; move a shared module to a leaf package, and tests that boot many plugins to the package’s own test package (`<dir>/test/package.json`).',
  })
})

NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)))
