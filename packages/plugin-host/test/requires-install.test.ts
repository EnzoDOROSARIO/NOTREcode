import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { ConfigProvider, Effect, FileSystem, Path, Schema } from 'effect'
import { installRequirements, installRequirementsContributions, makeRequirementsInstall } from '../src/requires-install.ts'

/** The plugin this seam belongs to: its contributions are the seam, and the test loads no other one. */
const requiresHost = (options: { readonly timeoutMs?: number } = {}) =>
  definePlugin({
    id: 'plugin-host-requirements',
    version: '1',
    operations: [installRequirements],
    setup: Effect.map(makeRequirementsInstall(options), installRequirementsContributions),
  })

/**
 * ai-accounts' `harness.installPlan` (Q18), standing in for the plugin that owns it: a harness CLI is installed with
 * its vendor's own step, and notrecode drives it here only by that operation's id.
 */
const HarnessTarget = Schema.Struct({
  runtime: Schema.String,
  executable: Schema.String,
  state: Schema.Literals(['missing', 'installed', 'manual']),
  resolvedPath: Schema.NullOr(Schema.String),
  command: Schema.NullOr(
    Schema.Struct({
      manager: Schema.String,
      argv: Schema.Array(Schema.String),
      pipesScript: Schema.Boolean,
      documentedAt: Schema.String,
    }),
  ),
  effects: Schema.String,
  rollback: Schema.String,
  hint: Schema.String,
})

const harnessInstallPlan = defineOperation({
  id: 'harness.installPlan',
  kind: 'query',
  input: Schema.Struct({ runtime: Schema.String }),
  output: Schema.Struct({ planId: Schema.String, createdAt: Schema.Number, targets: Schema.Array(HarnessTarget) }),
})

/** What the fixture harness plan answers for `claude`: the official npm install of that one CLI. */
const harnessPlanner = (argv: ReadonlyArray<string>) =>
  definePlugin({
    id: 'fixture-harness',
    version: '1',
    operations: [harnessInstallPlan],
    setup: Effect.succeed([
      contribute(harnessInstallPlan).impl({
        name: 'fixture',
        run: () =>
          Effect.succeed({
            planId: 'fixture',
            createdAt: 0,
            targets: [
              {
                runtime: 'claude',
                executable: 'claude',
                state: 'missing' as const,
                resolvedPath: null,
                command: { manager: 'npm', argv: [...argv], pipesScript: false, documentedAt: 'https://docs.anthropic.com/claude-code' },
                effects: 'Installs the CLI through npm.',
                rollback: 'Undo with `npm uninstall --global @anthropic-ai/claude-code`.',
                hint: `Runs \`${argv.join(' ')}\` once.`,
              },
            ],
          }),
      }),
    ]),
  })

/** PATH the child sees, and the only one the seam resolves commands on: `/usr/bin:/bin` keep `mkdir` and `chmod`. */
const withEnv =
  (env: Record<string, string>) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provide(effect, ConfigProvider.layer(ConfigProvider.fromUnknown(env)))

/** The requirement declarations these fixtures write, in the manifest form a plugin ships. */
interface FixtureRequires {
  readonly binaries?: ReadonlyArray<string | { readonly name: string; readonly version?: string; readonly why?: string }>
  readonly packages?: ReadonlyArray<{ readonly name: string; readonly version?: string; readonly why?: string }>
}

const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-requires-install-' })
  const bin = path.join(root, 'bin')
  const plugin = path.join(root, 'plugins', 'fixture')
  yield* fs.makeDirectory(bin, { recursive: true })
  yield* fs.makeDirectory(plugin, { recursive: true })

  const executable = (name: string, body: string) => fs.writeFileString(path.join(bin, name), body).pipe(Effect.andThen(fs.chmod(path.join(bin, name), 0o755)))
  const manifest = (requires: FixtureRequires) => fs.writeFileString(path.join(plugin, 'notrecode.plugin.json'), JSON.stringify({ id: 'fixture', requires }))
  return { root, bin, plugin, executable, manifest, searchPath: `${bin}:/usr/bin:/bin` }
})

/** A package manager faked at the boundary: it records its argv and writes what a real `pnpm add` would. */
const manager = (options: { readonly witness: string; readonly installs?: string }) =>
  [
    '#!/bin/sh',
    `printf '%s\\n' "$*" >> '${options.witness}'`,
    'mkdir -p node_modules/left-pad && printf \'{"name":"left-pad","version":"1.3.0"}\\n\' > node_modules/left-pad/package.json',
    ...(options.installs === undefined ? [] : [`printf '#!/bin/sh\\nprintf \\"9.9.9\\\\n\\"\\n' > '${options.installs}'`, `chmod 755 '${options.installs}'`]),
    'exit 0',
    '',
  ].join('\n')

describe('installing a plugin requirement', () => {
  // Windows has no execute bit and starts a bare name through PATHEXT (`vibe` is the npm shim `vibe.cmd`).
  it.live.runIf(globalThis.process.platform === 'win32')('finds a required CLI on Windows by its PATHEXT name, with no execute bit', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const { root, bin, plugin, manifest } = yield* scratch
        yield* fs.writeFileString(path.join(bin, 'vibe.cmd'), '@echo off\r\n')
        yield* manifest({ binaries: [{ name: 'vibe', why: 'it runs the model turns' }] })
        const kernel = yield* makeKernel([requiresHost()])
        const shown = yield* kernel
          .invoke(installRequirements, { plugin: 'fixture', directory: plugin })
          .pipe(withEnv({ PATH: bin, PATHEXT: '.COM;.EXE;.BAT;.CMD', HOME: root }))
        assert.deepStrictEqual(shown.plan.steps, [])
        assert.deepStrictEqual(shown.plan.manual, [])
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('plans the package manager step of a missing package, and runs nothing until it is approved', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const { root, bin, plugin, executable, manifest, searchPath } = yield* scratch
        const witness = `${root}/runs`
        yield* executable('pnpm', manager({ witness }))
        yield* manifest({ packages: [{ name: 'left-pad', version: '1.3.0', why: 'it pads the title' }] })
        const kernel = yield* makeKernel([requiresHost()])

        const shown = yield* kernel.invoke(installRequirements, { plugin: 'fixture', directory: plugin }).pipe(withEnv({ PATH: searchPath, HOME: root }))
        assert.deepStrictEqual(shown.ran, [])
        assert.strictEqual(shown.plan.steps.length, 1, 'the plan names the one step the machine is missing')
        const step = shown.plan.steps[0]
        assert.strictEqual(step?.name, 'left-pad')
        assert.strictEqual(step?.why, 'it pads the title')
        assert.deepStrictEqual(step?.argv, [`${bin}/pnpm`, 'add', 'left-pad@1.3.0'])
        assert.include(step?.undo ?? '', 'pnpm remove left-pad')
        assert.deepStrictEqual(shown.plan.manual, [])
        assert.isFalse(yield* fs.exists(witness), 'a plan alone runs nothing: the install waits for the approval')

        const ran = yield* kernel
          .invoke(installRequirements, { plugin: 'fixture', directory: plugin, approve: true, planId: shown.plan.planId })
          .pipe(withEnv({ PATH: searchPath, HOME: root }))
        assert.deepStrictEqual(
          ran.ran.map(result => [result.ok, result.exitCode]),
          [[true, 0]],
        )
        assert.strictEqual(yield* fs.readFileString(witness), 'add left-pad@1.3.0\n')
        const again = yield* kernel.invoke(installRequirements, { plugin: 'fixture', directory: plugin }).pipe(withEnv({ PATH: searchPath, HOME: root }))
        assert.deepStrictEqual(again.plan.steps, [], 'the plan is quiet once the machine meets the requirement')
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('refuses to run a plan the machine no longer matches', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const { root, plugin, executable, manifest, searchPath } = yield* scratch
        const witness = `${root}/runs`
        yield* executable('pnpm', manager({ witness }))
        yield* manifest({ packages: [{ name: 'left-pad', version: '1.3.0', why: 'it pads the title' }] })
        const kernel = yield* makeKernel([requiresHost({ timeoutMs: 20_000 })])
        const shown = yield* kernel.invoke(installRequirements, { plugin: 'fixture', directory: plugin }).pipe(withEnv({ PATH: searchPath, HOME: root }))

        // Something else installs the package between the plan and the approval: the approved plan is not the one this
        // machine would run, so the approval does not cover it.
        yield* fs.makeDirectory(path.join(plugin, 'node_modules', 'left-pad'), { recursive: true })
        yield* fs.writeFileString(path.join(plugin, 'node_modules', 'left-pad', 'package.json'), '{}')
        const refused = yield* Effect.flip(
          kernel
            .invoke(installRequirements, { plugin: 'fixture', directory: plugin, approve: true, planId: shown.plan.planId })
            .pipe(withEnv({ PATH: searchPath, HOME: root })),
        )
        assert.strictEqual(refused._tag, 'RequirementPlanNotApproved')
        assert.isFalse(yield* fs.exists(witness), 'a refused approval runs no step')

        // And an approval that carries no plan at all is refused the same way.
        const bare = yield* Effect.flip(
          kernel.invoke(installRequirements, { plugin: 'fixture', directory: plugin, approve: true }).pipe(withEnv({ PATH: searchPath, HOME: root })),
        )
        assert.strictEqual(bare._tag, 'RequirementPlanNotApproved')
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('names the step a person runs when notrecode has nothing it can install', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { root, plugin, manifest, searchPath } = yield* scratch
        yield* manifest({ binaries: [{ name: 'vibe', why: 'it runs the model turns' }] })
        const kernel = yield* makeKernel([requiresHost()])
        const shown = yield* kernel.invoke(installRequirements, { plugin: 'fixture', directory: plugin }).pipe(withEnv({ PATH: searchPath, HOME: root }))
        assert.deepStrictEqual(shown.plan.steps, [])
        assert.strictEqual(shown.plan.manual.length, 1)
        assert.strictEqual(shown.plan.manual[0]?.name, 'vibe')
        assert.include(shown.plan.manual[0]?.fix ?? '', 'PATH', 'the fix is a step in the user words, not a dead end')

        const refused = yield* Effect.flip(
          kernel
            .invoke(installRequirements, { plugin: 'fixture', directory: plugin, approve: true, planId: shown.plan.planId })
            .pipe(withEnv({ PATH: searchPath, HOME: root })),
        )
        assert.strictEqual(refused._tag, 'RequirementInstallFailed')
        if (refused._tag !== 'RequirementInstallFailed') return
        assert.deepStrictEqual(
          refused.stillMissing.map(each => each.name),
          ['vibe'],
        )
        assert.include(refused.hint, 'vibe')
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('does not call an install done because the step exited zero', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const { root, plugin, executable, manifest, searchPath } = yield* scratch
        const witness = `${root}/runs`
        yield* executable('pnpm', manager({ witness }))
        // The manager this machine has installs something else: it exits 0 and the requirement is still unmet.
        yield* manifest({ packages: [{ name: 'other-thing', version: '2.0.0', why: 'it formats the diff' }] })
        const kernel = yield* makeKernel([requiresHost()])
        const shown = yield* kernel.invoke(installRequirements, { plugin: 'fixture', directory: plugin }).pipe(withEnv({ PATH: searchPath, HOME: root }))
        const refused = yield* Effect.flip(
          kernel
            .invoke(installRequirements, { plugin: 'fixture', directory: plugin, approve: true, planId: shown.plan.planId })
            .pipe(withEnv({ PATH: searchPath, HOME: root })),
        )
        assert.strictEqual(refused._tag, 'RequirementInstallFailed')
        if (refused._tag !== 'RequirementInstallFailed') return
        assert.deepStrictEqual(
          refused.ran.map(result => [result.name, result.ok]),
          [['other-thing', true]],
          'the step itself passed',
        )
        assert.include(refused.message, 'other-thing still missing after the install')
        assert.deepStrictEqual(
          refused.stillMissing.map(each => each.name),
          ['other-thing'],
        )
        assert.isTrue(yield* fs.exists(witness), 'the step ran exactly once')
        assert.strictEqual(yield* fs.readFileString(witness), 'add other-thing@2.0.0\n')
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('takes a harness CLI\u2019s own installer, and proves it answers before calling the install done', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const { root, bin, plugin, executable, manifest, searchPath } = yield* scratch
        const witness = `${root}/runs`
        yield* manifest({ binaries: [{ name: 'claude', why: 'it runs the harness turns' }] })
        yield* executable('npm', manager({ witness, installs: `${bin}/claude` }))
        const kernel = yield* makeKernel([requiresHost(), harnessPlanner([`${bin}/npm`, 'install', '--global', '@anthropic-ai/claude-code'])])

        const shown = yield* kernel.invoke(installRequirements, { plugin: 'fixture', directory: plugin }).pipe(withEnv({ PATH: searchPath, HOME: root }))
        assert.deepStrictEqual(
          shown.plan.steps.map(step => step.argv),
          [[`${bin}/npm`, 'install', '--global', '@anthropic-ai/claude-code']],
        )
        assert.include(shown.plan.steps[0]?.undo ?? '', 'npm uninstall --global', 'the vendor rollback travels with the step')
        assert.deepStrictEqual(shown.plan.manual, [])

        const ran = yield* kernel
          .invoke(installRequirements, { plugin: 'fixture', directory: plugin, approve: true, planId: shown.plan.planId })
          .pipe(withEnv({ PATH: searchPath, HOME: root }))
        assert.deepStrictEqual(
          ran.ran.map(result => result.ok),
          [true],
        )
        assert.isTrue(yield* fs.exists(`${bin}/claude`), 'the CLI is on PATH once the installer ran')
        const again = yield* kernel.invoke(installRequirements, { plugin: 'fixture', directory: plugin }).pipe(withEnv({ PATH: searchPath, HOME: root }))
        assert.deepStrictEqual(again.plan.steps, [], 'an installed CLI is not planned again')
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )
})
