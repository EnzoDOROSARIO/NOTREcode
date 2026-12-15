import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { PortablePlatform } from '@notrecode/host/portable-platform'
import { Console, Effect, Path, Schema, Stdio } from 'effect'
import { WorkspaceGraph } from './cycles.ts'
import { WorkspaceUsage } from './unused.ts'

/**
 * `node tooling/workspace-cycles/main.ts [root]` (part of `pnpm run lint`): fails when the workspace packages'
 * dependency graph has a cycle, or a package lists a workspace dependency none of its sources references.
 * Dependencies and devDependencies count alike, as pnpm links and orders them.
 */

class WorkspaceCycles extends Schema.TaggedError<WorkspaceCycles>()('WorkspaceCycles', { message: Schema.String, hint: Schema.String }) {}
class UnusedWorkspaceDependencies extends Schema.TaggedError<UnusedWorkspaceDependencies>()('UnusedWorkspaceDependencies', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** The acceptance suite drives the built `notre` bundle; its manifest lists the plugins its criteria exercise end to end. */
const usageExempt = new Set(['@notrecode/acceptance'])

const program = Effect.gen(function* () {
  const path = yield* Path.Path
  const argument = (yield* (yield* Stdio.Stdio).args)[0]
  const root = argument === undefined ? path.resolve(import.meta.dirname, '../..') : path.resolve(argument)
  const manifests = yield* WorkspaceGraph.load(root)
  const cycles = WorkspaceGraph.cycles(WorkspaceGraph.edges(manifests))
  if (cycles.length > 0) {
    for (const cycle of cycles) yield* Console.error(`cycle: ${WorkspaceGraph.describe(cycle)}`)
    return yield* new WorkspaceCycles({
      message: `${cycles.length} workspace dependency cycle(s).`,
      hint: 'Depend on the other package’s schema-only `contracts` entry or invoke its operation through the kernel; move a shared module to a leaf package, and tests that boot many plugins to the package’s own test package (`<dir>/test/package.json`).',
    })
  }
  const unused = WorkspaceUsage.unused(yield* WorkspaceUsage.scan({ root, packages: manifests })).filter(edge => !usageExempt.has(edge.from))
  if (unused.length > 0) {
    for (const edge of unused) yield* Console.error(`unused: ${edge.from} → ${edge.to}`)
    return yield* new UnusedWorkspaceDependencies({
      message: `${unused.length} workspace dependenc${unused.length === 1 ? 'y' : 'ies'} no source references.`,
      hint: 'Remove each from that package.json and run `pnpm install --offline`; if the package reaches it another way (a plugin id string, a spawned path), reference its specifier or directory in that source.',
    })
  }
  return yield* Console.log(`No dependency cycle and no unused workspace dependency across ${manifests.length} workspace packages.`)
})

NodeRuntime.runMain(program.pipe(Effect.provide(PortablePlatform.layer(NodeServices.layer))))
