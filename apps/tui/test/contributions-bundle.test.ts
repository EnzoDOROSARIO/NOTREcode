import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import type { RolldownOutput } from 'rolldown'
import { bundleTui } from '../bench/bundle.ts'

/**
 * D2 splits the two hot registries, `plugins/agent-runtimes/src/plugin.ts` and `plugins/agent-loop/src/plugin.ts`, into
 * `src/contributions/` modules composed by a static import list in `plugin.ts` instead of a directory read: a release
 * bundle can only follow static import edges, so a plugin that read its own directory at boot would ship none of its
 * contributions. This proves the trade the split made is real — every domain module is a module of the shipped bundle,
 * inlined from the list, not left to a path that a bundle does not have.
 */

const moduleIds = (output: RolldownOutput): ReadonlyArray<string> => output.output.flatMap(item => (item.type === 'chunk' ? item.moduleIds : []))

/** The modules a bundle is expected to carry: each registry and each domain of its `contributions/`. */
const composedModules = (project: string): ReadonlyArray<string> =>
  [
    'plugins/agent-runtimes/src/plugin.ts',
    'plugins/agent-runtimes/src/contributions/run-common.ts',
    'plugins/agent-runtimes/src/contributions/views.ts',
    'plugins/agent-runtimes/src/contributions/inventory.ts',
    'plugins/agent-runtimes/src/contributions/run-kinds.ts',
    'plugins/agent-runtimes/src/contributions/agent-run.ts',
    'plugins/agent-runtimes/src/contributions/agents.ts',
    'plugins/agent-runtimes/src/contributions/steering.ts',
    'plugins/agent-runtimes/src/contributions/runs-control.ts',
    'plugins/agent-runtimes/src/contributions/warm.ts',
    'plugins/agent-loop/src/plugin.ts',
    'plugins/agent-loop/src/contributions/run-common.ts',
    'plugins/agent-loop/src/contributions/turn-summary.ts',
    'plugins/agent-loop/src/contributions/views.ts',
    'plugins/agent-loop/src/contributions/questions.ts',
    'plugins/agent-loop/src/contributions/queue.ts',
    'plugins/agent-loop/src/contributions/threads.ts',
    'plugins/agent-loop/src/contributions/composer.ts',
    'plugins/agent-loop/src/contributions/turns.ts',
    'plugins/agent-loop/src/contributions/steering.ts',
    'plugins/agent-loop/src/contributions/agents.ts',
    'plugins/agent-loop/src/contributions/context.ts',
    'plugins/agent-loop/src/contributions/seams.ts',
    'plugins/agent-loop/src/contributions/agents-detail.ts',
    'plugins/agent-loop/src/contributions/context-report.ts',
    'plugins/agent-loop/src/contributions/tools.ts',
    'plugins/agent-loop/src/contributions/compaction.ts',
    'plugins/agent-loop/src/contributions/settings.ts',
    'plugins/agent-loop/src/contributions/exposure.ts',
    'plugins/agent-loop/src/contributions/events.ts',
    'plugins/agent-loop/src/contributions/approval.ts',
  ].map(relative => `${project}/${relative}`)

describe('the shipped bundle carries every contribution domain of agent-runtimes and agent-loop', () => {
  it.live(
    'the TUI bundle inlines the registry and its domains, so no boot reads a directory',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const project = path.resolve(yield* path.fromFileUrl(new URL('../../../', import.meta.url)))
        const work = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-contributions-bundle-' })
        const expected = composedModules(project)
        // `bundleTui` embeds the distribution's built-in entries the way the CLI build does
        // (`tooling/composition/distribution-entries.ts`, the same function `apps/cli/build.ts` passes), so this bundle
        // carries the plugin graph a release boots.
        const shipped: ReadonlyArray<readonly [string, RolldownOutput]> = [
          [
            'the TUI bundle notre ships',
            yield* Effect.promise(() => bundleTui({ entry: path.join(project, 'apps/tui/src/main.ts'), outDir: path.join(work, 'tui'), write: false })),
          ],
        ]
        for (const [name, output] of shipped) {
          const ids = new Set(moduleIds(output))
          const missing = expected.filter(id => !ids.has(id))

          assert.deepStrictEqual(missing, [], `${name} does not carry these contribution modules: a boot would register none of their contributions`)
        }
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie),
    // One in-memory rolldown bundle of the TUI: measured at about 1.5 s on this machine, more when loaded.
    120_000,
  )
})
