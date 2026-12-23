import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import type { Plugin } from 'vitest/config'
import { WorkspaceGraph } from '../workspace-cycles/cycles.ts'

/** Every tsconfig in the repository (`test/config-inputs.test.ts` refuses a missing one). */
const tsconfigs = ['tsconfig.json', 'tsconfig.base.json', 'tooling/audit/tsconfig.json']

const decodeName = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct({ name: Schema.String })))

const contents = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* path.fromFileUrl(new URL('../../', import.meta.url))
  const compiler = (yield* Effect.forEach(tsconfigs, file => fs.readFileString(path.join(root, file)))).join('\n')
  const paths = [path.join(root, 'package.json'), ...(yield* WorkspaceGraph.manifestPaths(root))]
  const manifests = yield* Effect.forEach(paths, file => Effect.map(fs.readFileString(file), text => ({ folder: path.dirname(file), text })), {
    concurrency: 16,
  })

  return {
    compiler,
    byFolder: new Map(manifests.map(({ folder, text }) => [folder, text] as const)),
    byName: new Map(manifests.flatMap(({ text }) => Option.toArray(decodeName(text)).map(({ name }) => [name, text] as const))),
  }
})

/** Every quoted text that can start with a package name, `@scope/name` or `name`. */
const quotedName = /['"`]((?:@[\w.-]+\/)?[\w.-]+)/gu

/** The manifests that decide one module's imports: its own package's, and each workspace package's its source names. */
const manifestsOf = (known: Effect.Success<typeof contents>, id: string, source: string) => {
  const texts = new Set<string>()
  for (let at = id.lastIndexOf('/'); at > 0; at = id.lastIndexOf('/', at - 1)) {
    const own = known.byFolder.get(id.slice(0, at))
    if (own === undefined) continue
    texts.add(own)
    break
  }
  for (const [, name = ''] of source.matchAll(quotedName)) {
    const named = known.byName.get(name)
    if (named !== undefined) texts.add(named)
  }

  return [...texts].sort()
}

/**
 * Puts into the key of Vitest's module cache what its compiled code depends on and Vitest leaves out: the content of the
 * tsconfigs (vitest-dev/vitest#11575), and the manifests an import resolves through. Compiled code holds the files its
 * imports resolved to, so a package whose `exports` moved kept being read at the old file. Every module gets all tsconfigs
 * and only the manifests its own imports name; all are read once per run. They are not imports of `vitest.config.ts`,
 * although that also reaches the key: test selection and the result cache would then count each `include` edit as a change
 * to every test.
 *
 * Old modules this does not catch, which main's full run does because it keeps the cache off:
 * - a file edited by hand under `node_modules` with the lockfile unchanged;
 * - a tsconfig or a manifest edited during a watch session (restart it);
 * - what a Vite plugin reads from a file or the environment (no plugin of ours compiles code today).
 */
const plugin = (): Plugin => {
  const read = Effect.runPromise(contents.pipe(Effect.provide(NodeServices.layer)))

  return {
    name: 'notrecode:module-cache-key',
    async configureVitest({ defineCacheKeyGenerator }) {
      const known = await read
      defineCacheKeyGenerator(({ id, sourceCode }) => [known.compiler, ...manifestsOf(known, id, sourceCode)].join('\n'))
    },
  }
}

export const CacheKey = { tsconfigs, plugin }
