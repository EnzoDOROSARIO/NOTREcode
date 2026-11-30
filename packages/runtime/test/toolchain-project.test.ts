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

/** The floors one manifest asks for, named as the project root's `package.json`. */
const floorsOf = (manifest: Record<string, unknown>) => Option.getOrThrow(Toolchain.projectFloors({ file: '/scratch/project/package.json', manifest }))

describe('a project that raises the toolchain floor', () => {
  /** A project never talks this build below the version its own code relies on: the higher of the two wins. */
  it.effect('ignores a floor at or below the manifest’s, so the manifest still decides', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const finding = yield* inProject({ home: dirs.home, project: dirs.project, manifest: { engines: { node: '>=1.0.0' } }, requirements: [nodeRow] })
      assert.strictEqual(finding.status, 'ok', finding.summary)
      assert.notInclude(finding.summary, '1.0.0', 'a lower floor never lowers the manifest’s')
      assert.include(finding.summary, `node ${nodeVersion}`)
      assert.isTrue(Option.isNone(Toolchain.projectFloors({ file: '/scratch/project/package.json', manifest: { engines: { node: '>=1.0.0' } } })), 'the manifest keeps its own floor')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it('reads a pin with corepack’s integrity suffix, and ignores a manager that says nothing about pnpm', () => {
    assert.deepEqual(floorsOf({ packageManager: 'pnpm@14.0.0+sha512.abc' }).raised.pnpm, { floor: '14.0.0', field: 'packageManager' })
    assert.isTrue(Option.isNone(Toolchain.projectFloors({ file: '/scratch/project/package.json', manifest: { packageManager: 'yarn@4.1.0' } })))
    // The manifest's own pin raises nothing: it is already the floor every row is held to.
    assert.isTrue(Option.isNone(Toolchain.projectFloors({ file: '/scratch/project/package.json', manifest: { packageManager: 'pnpm@12.23.0' } })))
  })

  it.effect('says a raised floor is met when the machine is new enough, and still names what raised it', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const finding = yield* inProject({ home: dirs.home, project: dirs.project, manifest: { engines: { node: '>=24.11.1' } }, requirements: [nodeRow] })
      assert.strictEqual(finding.status, 'ok', finding.summary)
      assert.include(finding.summary, 'package.json')
      assert.include(finding.summary, '24.11.1')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('reads no floor from a project that pins none', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const empty = yield* inProject({ home: dirs.home, project: dirs.project, manifest: { name: 'nothing-pinned' }, requirements: [nodeRow] })
      assert.strictEqual(empty.status, 'ok', empty.summary)
      assert.notInclude(empty.summary, 'package.json')
      assert.isTrue(Option.isNone(Toolchain.projectFloors({ file: '/scratch/project/package.json', manifest: { name: 'nothing-pinned' } })))
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
