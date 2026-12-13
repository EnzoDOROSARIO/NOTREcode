/**
 * Compares two CLI builds' bundle graphs, file by file, and summarises the head build's `forge.json` command closures:
 * the graph half of plans/work/composition.md chunk 4. Build both trees with identical settings first:
 *
 *     node apps/cli/build.ts --no-binaries --no-web --out-dir /tmp/forge/base   # in the baseline tree
 *     node apps/cli/build.ts --no-binaries --no-web --out-dir /tmp/forge/head   # in the tree under test
 *     node apps/cli/bench/forge-graph.ts --base /tmp/forge/base --head /tmp/forge/head
 *
 * Every `.mjs` file is hashed with its chunk-name hashes (`-CkjvHWRB.mjs`) blanked, then the two builds' hashes are
 * compared as multisets: equal content under another hash name is the same code, so the "identical" count is the
 * evidence that a change did not move the graph. Each build stamps a random build id into the entry
 * (`globalThis.NOTRE_BUILD_ID`), which renames every chunk whose hash covers it, so two builds of one source still differ
 * in a few files (4 of 607 on 2026-12-06, the entry among them): compare a change against that floor, not against zero.
 * Startup and RSS are measured apart (hyperfine, GNU time); `apps/cli/bench/forge-graph.md` holds a run.
 */
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Option, Path, Schema, Stdio } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { CompositionForge } from '../../../tooling/composition/forge.ts'

class UsageError extends Schema.TaggedError<UsageError>()('UsageError', { message: Schema.String }) {}

const usage = 'node apps/cli/bench/forge-graph.ts --base <dist> --head <dist>'

/** A chunk file name's content hash, as rolldown writes `chunks/[name]-[hash].mjs`. */
const chunkHash = /-[\w-]{8}\.mjs/gu

/** Every emitted `.mjs` of one build: its path relative to `dist/`, its size and its hash-blind content hash. */
const filesOf = Effect.fn('forge graph read')(function* (dist: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const digest = yield* Digest.Digest
  const names = (yield* fs.readDirectory(dist, { recursive: true })).filter(name => name.endsWith('.mjs') && !name.startsWith('isolation'))
  return yield* Effect.forEach(names, name =>
    Effect.gen(function* () {
      const bytes = yield* fs.readFile(path.join(dist, name))

      const blind = new TextEncoder().encode(new TextDecoder().decode(bytes).replaceAll(chunkHash, '-#.mjs'))
      return { name, bytes: bytes.length, sha256: yield* digest.digestHex(Digest.sha256, blind) }
    }),
  )
})

const kib = (bytes: number) => `${(bytes / 1024).toFixed(1)} KiB`
const total = (files: ReadonlyArray<{ readonly bytes: number }>) => files.reduce((sum, file) => sum + file.bytes, 0)
const entryBytes = (files: ReadonlyArray<{ readonly name: string; readonly bytes: number }>) => files.find(file => file.name === 'notre.mjs')?.bytes ?? 0

const quantile = (values: ReadonlyArray<number>, q: number) => {
  const sorted = values.toSorted((left, right) => left - right)
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0
}

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const args = yield* (yield* Stdio.Stdio).args
  const flag = (name: string) => {
    const index = args.indexOf(name)
    return index === -1 ? undefined : args[index + 1]
  }
  const base = flag('--base')
  const head = flag('--head')
  if (base === undefined || head === undefined) return yield* new UsageError({ message: `usage: ${usage}` })

  const [baseFiles, headFiles] = yield* Effect.all([filesOf(base), filesOf(head)])
  // Content, not names: two chunks can share a name (`index-#.mjs`), so count hashes on each side.
  const counts = (files: ReadonlyArray<{ readonly sha256: string }>) => {
    const tally = new Map<string, number>()
    for (const file of files) tally.set(file.sha256, (tally.get(file.sha256) ?? 0) + 1)
    return tally
  }
  const baseCounts = counts(baseFiles)
  const same = [...counts(headFiles)].reduce((sum, [hash, count]) => sum + Math.min(count, baseCounts.get(hash) ?? 0), 0)
  const changed = headFiles.filter(file => !baseCounts.has(file.sha256)).map(file => file.name)

  yield* Console.log('| | base | head |')
  yield* Console.log('| --- | ---: | ---: |')
  yield* Console.log(`| entry \`notre.mjs\` | ${entryBytes(baseFiles)} B | ${entryBytes(headFiles)} B |`)
  yield* Console.log(`| emitted files | ${baseFiles.length} | ${headFiles.length} |`)
  yield* Console.log(`| emitted bytes | ${kib(total(baseFiles))} | ${kib(total(headFiles))} |`)
  yield* Console.log('')
  yield* Console.log(
    `identical content: ${same} of ${headFiles.length}; head files with no identical base file: ${changed.length} (${changed.slice(0, 5).join(', ') || 'none'})`,
  )

  const forgeFile = path.join(head, 'forge.json')
  if (!(yield* fs.exists(forgeFile))) return
  const forge = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(CompositionForge.Manifest))(yield* fs.readFileString(forgeFile))
  const known = forge.commands.flatMap(row => (row.closure.status === 'known' ? [{ command: row.command, ...row.closure }] : []))
  const bytes = known.map(row => row.bytes)
  const chunks = known.map(row => row.chunks.length)
  const packages = known.map(row => row.packages.length)
  const largest = known.toSorted((left, right) => right.bytes - left.bytes)[0]
  yield* Console.log('')
  yield* Console.log(
    `forge.json ${forge.fingerprint.slice(0, 12)}: ${forge.commands.length} commands, ${forge.commands.length - known.length} unknown closures`,
  )
  yield* Console.log(
    `entry ${forge.entry.bytes} B (${forge.entry.modules} modules); eager ${forge.entry.eager.chunks} chunk(s), ${forge.entry.eager.bytes} B; lazy ${forge.lazy.chunks} chunks, ${forge.lazy.modules} modules, ${kib(forge.lazy.bytes)}`,
  )
  yield* Console.log('| per-command closure | min | median | p90 | max |')
  yield* Console.log('| --- | ---: | ---: | ---: | ---: |')
  yield* Console.log(`| bytes | ${kib(quantile(bytes, 0))} | ${kib(quantile(bytes, 0.5))} | ${kib(quantile(bytes, 0.9))} | ${kib(quantile(bytes, 1))} |`)
  yield* Console.log(`| chunks | ${quantile(chunks, 0)} | ${quantile(chunks, 0.5)} | ${quantile(chunks, 0.9)} | ${quantile(chunks, 1)} |`)
  yield* Console.log(`| plugin packages | ${quantile(packages, 0)} | ${quantile(packages, 0.5)} | ${quantile(packages, 0.9)} | ${quantile(packages, 1)} |`)
  yield* Console.log(
    Option.match(Option.fromUndefinedOr(largest), {
      onNone: () => '',
      onSome: row => `largest closure: notre ${row.command} (${row.packages.length} plugin packages)`,
    }),
  )
})

program.pipe(
  Effect.tapErrorTag('UsageError', error => Console.error(error.message)),
  Effect.provide([NodeServices.layer, Digest.layerWebCrypto]),
  NodeRuntime.runMain,
)
