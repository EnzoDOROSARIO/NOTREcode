import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { carriedBeyond, makeCoreClosure } from '../core-closure.ts'
import { readDistribution } from '../distribution.ts'

/**
 * `tooling/composition/core-split.allow.json`: the plugin packages a core still has to carry beyond its own list, because
 * something it loads imports their runtime code statically (tooling/composition/README.md, the CLI core split). The list only shrinks: a new
 * static edge out of the core fails here, and so does an entry nothing needs any more.
 */
const Carried = Schema.Array(Schema.Struct({ package: Schema.String, reason: Schema.String }))
const AllowFile = Schema.fromJsonString(Schema.Struct({ bootstrap: Carried, binary: Carried }))

const describeEdges = (carried: ReadonlyMap<string, ReadonlyArray<{ readonly from: string; readonly specifier: string }>>, names: ReadonlyArray<string>) =>
  names.map(name => `${name} (${(carried.get(name) ?? []).map(edge => `${edge.from} → ${edge.specifier}`).join('; ')})`).join('\n  ')

describe('the core split (S1 bootstrap, S15 offline set)', () => {
  // reason: parses every module `apps/cli/src/main.ts` reaches (about 2 500 files) once, then walks the graph per set
  it.effect(
    'each core carries exactly the packages core-split.allow.json names, transitively',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = path.resolve(yield* path.fromFileUrl(new URL('../../../', import.meta.url)))
        const distribution = yield* readDistribution({ root })
        const allow = yield* fs
          .readFileString(path.join(root, 'tooling/composition/core-split.allow.json'))
          .pipe(Effect.flatMap(Schema.decodeUnknownEffect(AllowFile)))
        const closure = yield* makeCoreClosure(root)

        assert.isNotEmpty(distribution.bootstrap, 'packages/runtime/distribution.json names the bootstrap (S1)')
        assert.deepStrictEqual(
          distribution.bootstrap.filter(name => distribution.offline.includes(name)),
          [],
          'a package is in the bootstrap or in the offline set, not both',
        )
        assert.deepStrictEqual(
          [...distribution.bootstrap, ...distribution.offline].filter(name => !closure.plugins.includes(name) || !distribution.packages.has(name)),
          [],
          'the bootstrap and the offline set name plugin packages the distribution ships',
        )

        for (const [name, keep, listed] of [
          ['bootstrap', distribution.bootstrap, allow.bootstrap],
          ['binary', [...distribution.bootstrap, ...distribution.offline], allow.binary],
        ] as const) {
          const carried = yield* carriedBeyond({ closure, keep: new Set(keep) })
          const allowed = new Set(listed.map(entry => entry.package))
          const added = [...carried.keys()].filter(packageName => !allowed.has(packageName)).sort()
          const stale = [...allowed].filter(packageName => !carried.has(packageName)).sort()
          assert.deepStrictEqual(
            added,
            [],
            `the ${name} core now imports these plugin packages' runtime code statically, so a build without them cannot load:\n  ${describeEdges(carried, added)}\nLoad it with import() through a loader row, import its contracts subpath, or move the code into the core.`,
          )
          assert.deepStrictEqual(stale, [], `the ${name} core no longer needs these: remove them from tooling/composition/core-split.allow.json`)
        }
      }).pipe(Effect.provide(NodeServices.layer)),
    30_000,
  )
})
