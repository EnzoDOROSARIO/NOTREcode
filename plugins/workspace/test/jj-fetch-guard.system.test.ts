import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { installationDoctor } from '@notrecode/runtime-contracts/doctor'
import { threadsPlugin } from '@notrecode/threads'
import { toolsCorePlugin } from '@notrecode/tools-core'
import { Effect, FileSystem, Path } from 'effect'
import { workspacesCreate } from '../src/contracts.ts'
import { workspacePlugin } from '../src/index.ts'
import { initRepo, jjEnvironment, services } from './harness.ts'

/** The doctor with no check of its own: the report the workspace plugin appends its `jj-fetch` finding to. */
const doctorFixture = definePlugin({
  id: 'doctor-fixture',
  version: '0.0.0',
  operations: [installationDoctor],
  setup: Effect.succeed([contribute(installationDoctor).impl({ name: 'fixture', run: () => Effect.succeed({ worst: 'ok' as const, findings: [] }) })]),
})

describe('doctor finding jj-fetch', () => {
  it.live(
    'warns while a fetch in a known repository drops commits, reading the value in effect there and not only the user’s',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const { root } = yield* initRepo
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-jj-config-' })
        const config = path.join(directory, 'config.toml')
        yield* fs.writeFileString(config, '')
        const kernel = yield* makeKernelWithBus([
          threadsPlugin,
          workspacePlugin({ environment: { ...jjEnvironment, JJ_CONFIG: config } }),
          toolsCorePlugin(),
          doctorFixture,
        ])
        yield* kernel.invoke(workspacesCreate, { thread: 't-known', project: root })
        const report = kernel.invoke(installationDoctor, {})
        const finding = Effect.map(report, ({ findings }) => findings.find(each => each.check === 'jj-fetch'))

        const byDefault = yield* finding
        assert.strictEqual(byDefault?.status, 'warn', 'jj drops them by default')
        assert.include(byDefault?.summary ?? '', root)
        assert.include(byDefault?.hint ?? '', 'jj config set --user git.abandon-unreachable-commits false')
        assert.strictEqual((yield* report).worst, 'warn')

        const safe = '[git]\nabandon-unreachable-commits = false\n'
        yield* fs.writeFileString(config, safe)
        assert.strictEqual((yield* finding)?.status, 'ok')

        // The user's value is safe, but another one applies inside this repository only.
        const here = JSON.stringify(yield* fs.realPath(root))
        yield* fs.writeFileString(config, `${safe}\n[[--scope]]\n--when.repositories = [${here}]\n[--scope.git]\nabandon-unreachable-commits = true\n`)
        assert.strictEqual((yield* finding)?.status, 'warn')

        yield* fs.writeFileString(config, 'not toml')
        assert.strictEqual((yield* finding)?.status, 'skipped', 'a jj that cannot answer is never reported as safe')
      }).pipe(Effect.scoped, Effect.provide(services)),
    // Real jj processes: a repository, a workspace and one config read per case.
    30_000,
  )
})
