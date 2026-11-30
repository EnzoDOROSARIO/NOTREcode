import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Path } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { loadConfig, RuntimeConfig } from '../src/config.ts'
import type { DoctorFinding } from '../src/doctor-contracts.ts'
import { type ToolRequirement, Toolchain } from '../src/toolchain.ts'
import { environment, scratch } from './harness.ts'

/** What the stand-in `node` prints: newer than the manifest's floor and older than any project floor below. */
const nodeVersion = '24.21.0'

/**
 * The `node` row the manifest declares, with a stand-in that answers a fixed version instead of this machine's: the row
 * and everything under test is the real one, only the executable's output is pinned, so the floor is what decides.
 */
const nodeRow: ToolRequirement = {
  tool: 'node',
  minimum: '24.11.0',
  required: true,
  why: 'Node 24 runs a `.ts` file directly and answers `node --run`',
  upgrade: 'Install Node 24 with fnm (`.node-version` pins it).',
  versionArgs: ['-e', `console.log('${nodeVersion}')`],
}

/**
 * The `tools` finding `mao doctor` answers in one scratch project: the `package.json` it carries, the config a runtime
 * boots with in that project, and the rows the test declares — the same service the doctor's own check finds at run
 * time, so the project reaches the check without a caller passing a path.
 */
const toolsInProject = (options: {
  readonly home: string
  readonly project: string
  readonly manifest: Record<string, unknown>
  readonly requirements: ReadonlyArray<ToolRequirement>
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.writeFileString(path.join(options.project, 'package.json'), JSON.stringify(options.manifest))
    const config = yield* loadConfig({ project: options.project }).pipe(Effect.provide(environment({ MAOCODE_HOME: options.home })))
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    return yield* Toolchain.read({ spawner: Option.some(spawner), requirements: options.requirements }).pipe(
      Effect.provideService(RuntimeConfig, config),
    )
  })

const inProject = (options: {
  readonly home: string
  readonly project: string
  readonly manifest: Record<string, unknown>
  readonly requirements: ReadonlyArray<ToolRequirement>
}): Effect.Effect<DoctorFinding> => toolsInProject(options).pipe(Effect.provide(NodeServices.layer))

describe('a project that raises the toolchain floor', () => {
  /**
   * The floor a project needs and this build's manifest does not know: a repository whose Node requirement moved past
   * the manifest answered `met` for a host the project's own `engines` refuses, so `mao doctor` sent that host on.
   */
  it.effect('holds node to the floor `engines.node` raises, and says which file raised it', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const finding = yield* inProject({ home: dirs.home, project: dirs.project, manifest: { engines: { node: '>=99.0.0' } }, requirements: [nodeRow] })
      assert.strictEqual(finding.check, 'tools')
      assert.strictEqual(finding.status, 'fail', 'a required tool below the floor its project raises is a failure')
      assert.include(finding.summary, `node ${nodeVersion} is below 99.0.0`)
      assert.include(finding.summary, 'package.json', 'the row names the file that raised the floor')
      assert.include(finding.summary, 'engines.node', 'the row names the field that raised it')
      assert.include(finding.hint ?? '', 'Install Node 24 with fnm', 'the hint keeps the manifest’s upgrade step for node')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  /** A project never talks this build below the version its own code relies on: the higher of the two wins. */
  it.effect('ignores a floor at or below the manifest’s, so the manifest still decides', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const finding = yield* inProject({ home: dirs.home, project: dirs.project, manifest: { engines: { node: '>=1.0.0' } }, requirements: [nodeRow] })
      assert.strictEqual(finding.status, 'ok', finding.summary)
      assert.notInclude(finding.summary, '1.0.0', 'a lower floor never lowers the manifest’s')
      assert.include(finding.summary, `node ${nodeVersion}`)
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('says a raised floor is met when the machine is new enough, and still names what raised it', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const finding = yield* inProject({ home: dirs.home, project: dirs.project, manifest: { engines: { node: '>=24.11.1' } }, requirements: [nodeRow] })
      assert.strictEqual(finding.status, 'ok', finding.summary)
      assert.include(finding.summary, 'package.json')
      assert.include(finding.summary, '24.11.1')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  /**
   * The one shape this check compares is `>=x.y.z`: a range it cannot order (`^20.11.0`, `>=20 <22`) is a warn naming
   * the field and the shape to write, never a floor read as if it were a bare minimum.
   */
  it.effect('warns, naming the field, about a range it cannot read instead of guessing a floor', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const finding = yield* inProject({ home: dirs.home, project: dirs.project, manifest: { engines: { node: '^20.11.0' } }, requirements: [nodeRow] })
      assert.strictEqual(finding.status, 'warn', 'a range this check cannot read is a warning, not a silent floor')
      assert.include(finding.summary, 'engines.node')
      assert.include(finding.summary, 'package.json')
      assert.include(finding.hint ?? '', '>=', 'the hint says the shape this check reads')
      assert.notInclude(finding.summary, `node ${nodeVersion} is below`, 'a range it cannot read never becomes a floor')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('reads no floor from a project that pins none', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const empty = yield* inProject({ home: dirs.home, project: dirs.project, manifest: { name: 'nothing-pinned' }, requirements: [nodeRow] })
      assert.strictEqual(empty.status, 'ok', empty.summary)
      assert.notInclude(empty.summary, 'package.json')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
