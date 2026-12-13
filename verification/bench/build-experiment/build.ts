/**
 * Builds every variant the build experiment measures into `verification/bench/build-experiment/dist/` and prints how long each took.
 *
 *   node verification/bench/build-experiment/build.ts [--only cli,cli-modules,cli-packages,tui,sdk,runtime,web-dev,packages]
 *
 * 1. `cli`: `apps/cli/build.ts --out-dir`, the shipped whole-program bundle (code-split) plus the Bun bytecode binary.
 * 2. `cli-modules`: the same graph with `preserveModules`: one JS file per source module, what per-package `dist/`
 *    builds in unbundled mode (tsdown `unbundle`) would load — the sources minus type stripping.
 * 3. `cli-packages`: one chunk per workspace package and per dependency, what per-package bundled `dist/` builds load.
 * 4. `tui`, `sdk`, `runtime`, `web-dev`: whole-program bundles of the other shipped entries (`web-dev` keeps
 *    `node_modules` external: Vite and its plugins resolve their own files at run time).
 * 5. `packages`: a per-package build of every workspace package (each `exports` entry, dependencies external), to time
 *    what a per-package build step costs.
 */
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Clock, Console, Effect, FileSystem, Path, Schema, Stdio } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Host } from '../../../packages/host/src/index.ts'
// verification/bench/ is not a workspace package: borrow the CLI's pinned rolldown.
import { build, type BuildOptions, type Plugin } from '../../../apps/cli/node_modules/rolldown/dist/index.mjs'

const PackageManifest = Schema.Struct({ name: Schema.String, exports: Schema.optional(Schema.Record(Schema.String, Schema.String)) })
const decodeManifest = Schema.decodeUnknownEffect(Schema.fromJsonString(PackageManifest))

const timed = <A, E, R>(label: string, effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const started = yield* Clock.currentTimeMillis
    const result = yield* effect
    const millis = (yield* Clock.currentTimeMillis) - started
    yield* Console.log(`${label}\t${millis} ms`)

    return { label, millis, result }
  })

const rolldown = (options: BuildOptions) => Effect.promise(() => build({ platform: 'node', logLevel: 'silent', ...options }))

/** `.../node_modules/.pnpm/<pkg>@<v>/node_modules/<pkg>/...` or `.../packages/<dir>/src/...` → the package's chunk name. */
const packageOf = (id: string) => {
  // A `*main.ts` runs on import: grouping it into its package's chunk would run it whenever that package loads.
  if (id.endsWith('main.ts')) return null
  const dependency = /node_modules[\\/](?!\.pnpm)((?:@[^\\/]+[\\/])?[^\\/]+)/u.exec(id.slice(id.lastIndexOf('node_modules')))
  if (dependency?.[1] !== undefined) return `dep-${dependency[1].replace(/[\\/@]/gu, '_')}`
  const workspace = /[\\/](packages|plugins|apps)[\\/]([^\\/]+)[\\/]/u.exec(id)
  return workspace === null ? null : `${workspace[1]}-${workspace[2]}`
}

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const argv = yield* (yield* Stdio.Stdio).args
  const onlyFlag = argv.indexOf('--only')
  const only = onlyFlag === -1 ? null : new Set((argv[onlyFlag + 1] ?? '').split(','))
  const wanted = (name: string) => only === null || only.has(name)
  const here = path.dirname(yield* path.fromFileUrl(new URL(import.meta.url)))
  const repo = path.resolve(here, '../../..')
  const dist = path.join(here, 'dist')
  const cliEntry = path.join(repo, 'apps/cli/src/main.ts')
  const fresh = (name: string) => fs.remove(path.join(dist, name), { recursive: true, force: true }).pipe(Effect.as(path.join(dist, name)))
  const results: Array<{ label: string; millis: number }> = []
  yield* fs.makeDirectory(dist, { recursive: true })

  if (wanted('cli')) {
    const out = yield* fresh('cli')
    const node = (yield* Host).execPath
    const built = yield* timed(
      'cli (rolldown bundle + bun bytecode)',
      spawner.exitCode(ChildProcess.make(node, [path.join(repo, 'apps/cli/build.ts'), '--out-dir', out], { cwd: repo, stdout: 'inherit', stderr: 'inherit' })),
    )
    results.push(built)
  }
  if (wanted('cli-bundle-only')) {
    const out = yield* fresh('cli-bundle-only')
    const node = (yield* Host).execPath
    results.push(
      yield* timed(
        'cli (rolldown bundle only)',
        spawner.exitCode(
          ChildProcess.make(node, [path.join(repo, 'apps/cli/build.ts'), '--out-dir', out, '--no-binaries'], {
            cwd: repo,
            stdout: 'inherit',
            stderr: 'inherit',
          }),
        ),
      ),
    )
  }
  if (wanted('cli-modules')) {
    const out = yield* fresh('cli-modules')
    results.push(
      yield* timed(
        'cli-modules (preserveModules)',
        rolldown({
          input: { notre: cliEntry },
          external: ['bun:sqlite'],
          output: { dir: out, format: 'esm', preserveModules: true, preserveModulesRoot: repo, entryFileNames: '[name].mjs' },
        }),
      ),
    )
  }
  if (wanted('cli-packages')) {
    const out = yield* fresh('cli-packages')
    results.push(
      yield* timed(
        'cli-packages (one chunk per package)',
        rolldown({
          input: cliEntry,
          external: ['bun:sqlite'],
          output: {
            dir: out,
            format: 'esm',
            minify: true,
            entryFileNames: 'notre.mjs',
            chunkFileNames: 'chunks/[name]-[hash].mjs',
            codeSplitting: { groups: [{ name: packageOf }] },
          },
        }),
      ),
    )
  }
  const wholeProgram = (name: string, input: string) =>
    Effect.gen(function* () {
      const out = yield* fresh(name)
      results.push(
        yield* timed(
          name,
          rolldown({
            input,
            external: ['bun:sqlite'],
            output: { dir: out, format: 'esm', minify: true, entryFileNames: `${name}.mjs`, chunkFileNames: 'chunks/[name]-[hash].mjs' },
          }),
        ),
      )
    })
  // Dependencies stay imports, by absolute path (a bundle in verification/bench/ does not resolve `vite` or `effect` by name); only
  // workspace code is bundled.
  const externalDependencies: Plugin = {
    name: 'external-dependencies',
    resolveId: async function (source, importer) {
      if (source.startsWith('.') || path.isAbsolute(source) || source.startsWith('@notrecode/') || source.startsWith('node:')) return null
      const resolved = await this.resolve(source, importer, { skipSelf: true })
      return resolved === null ? { id: source, external: true } : { id: resolved.id, external: 'absolute' }
    },
  }
  if (wanted('tui')) yield* wholeProgram('tui', path.join(repo, 'apps/tui/src/main.ts'))
  if (wanted('sdk')) yield* wholeProgram('sdk', path.join(here, 'entries/sdk-first-call.ts'))
  if (wanted('sdk-workspace')) {
    const out = yield* fresh('sdk-workspace')
    results.push(
      yield* timed(
        'sdk-workspace (workspace bundled, effect and other dependencies external)',
        rolldown({
          input: path.join(here, 'entries/sdk-first-call.ts'),
          plugins: [externalDependencies],
          output: { dir: out, format: 'esm', minify: true, entryFileNames: 'sdk-workspace.mjs', chunkFileNames: 'chunks/[name]-[hash].mjs' },
        }),
      ),
    )
  }
  if (wanted('runtime')) yield* wholeProgram('runtime', path.join(here, 'entries/runtime-boot.ts'))
  if (wanted('web-dev')) {
    const out = yield* fresh('web-dev')
    const webSrc = path.join(repo, 'apps/web/src')
    results.push(
      yield* timed(
        'web-dev (workspace bundled, node_modules external)',
        rolldown({
          input: path.join(webSrc, 'dev.ts'),
          plugins: [externalDependencies],
          // dev.ts finds index.html and the Vite config next to its own sources.
          transform: { define: { 'import.meta.dirname': JSON.stringify(webSrc) } },
          output: { dir: out, format: 'esm', minify: true, entryFileNames: 'web-dev.mjs', chunkFileNames: 'chunks/[name]-[hash].mjs' },
        }),
      ),
    )
  }
  if (wanted('packages')) {
    const out = yield* fresh('packages')
    const manifests = [
      ...(yield* fs.readDirectory(path.join(repo, 'packages'))).map(name => path.join(repo, 'packages', name)),
      ...(yield* fs.readDirectory(path.join(repo, 'plugins'))).map(name => path.join(repo, 'plugins', name)),
    ]
    const packages = yield* Effect.forEach(manifests, directory =>
      fs.readFileString(path.join(directory, 'package.json')).pipe(
        Effect.flatMap(decodeManifest),
        Effect.map(manifest => ({ directory, manifest })),
        Effect.option,
      ),
    )
    const buildPackage = (directory: string, exportsMap: Readonly<Record<string, string>>, name: string) =>
      rolldown({
        input: Object.fromEntries(Object.entries(exportsMap).map(([key, file]) => [key === '.' ? 'index' : key.slice(2), path.join(directory, file)])),
        // Per-package: everything that is not this package's own file stays an import.
        external: id => !id.startsWith('.') && !(path.isAbsolute(id) && id.startsWith(directory)),
        output: { dir: path.join(out, name), format: 'esm', entryFileNames: '[name].mjs', chunkFileNames: '_chunks/[name]-[hash].mjs' },
      })
    const present = packages.flatMap(entry =>
      entry._tag === 'Some' && entry.value.manifest.exports !== undefined
        ? [{ directory: entry.value.directory, exportsMap: entry.value.manifest.exports, name: entry.value.manifest.name.replace('@notrecode/', '') }]
        : [],
    )
    results.push(
      yield* timed(
        `packages (${present.length} per-package builds, sequential)`,
        Effect.forEach(present, entry => buildPackage(entry.directory, entry.exportsMap, entry.name), { discard: true }),
      ),
    )
    results.push(
      yield* timed(
        `packages (${present.length} per-package builds, concurrency 10)`,
        Effect.forEach(present, entry => buildPackage(entry.directory, entry.exportsMap, entry.name), { discard: true, concurrency: 10 }),
      ),
    )
  }
  yield* fs.writeFileString(
    path.join(dist, 'build-times.jsonl'),
    results.map(entry => `${JSON.stringify({ label: entry.label, millis: entry.millis })}\n`).join(''),
    { flag: 'a' },
  )
})

program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
