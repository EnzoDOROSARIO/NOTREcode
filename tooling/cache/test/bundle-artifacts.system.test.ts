import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { layerNode } from '@notrecode/host'
import { Effect, FileSystem, Layer, Option, Path, type PlatformError, Ref, Stream } from 'effect'
import { Digest, SecureRandom, Signature } from 'effect/crypto'
import { FetchHttpClient, HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import {
  artifactEpoch,
  type BlobStore,
  buildBundle,
  BundleFailed,
  type BundleLane,
  type BundleManifest,
  bundleKey,
  bundleLimits,
  collectBundleFiles,
  httpBlobs,
  localBlobs,
  manifestEntry,
  publishBundle,
  restoreBundle,
  type RunBuild,
} from '../bundle-artifacts.ts'
import { readTree } from '../inputs.ts'
import { type Entry, type Signer, type Store, Stores, type TrustedKeys } from '../store.ts'

/**
 * The bundle lane end to end over a real loopback R2 wire: a writer signs a manifest for a built tree and uploads it with
 * its blobs by digest, a reader in another home (its own local store, its own trusted keys) restores byte-identical
 * files without spawning a builder, and every hostile manifest — another key, another tree, a truncated blob, a path
 * that leaves the directory — is refused before anything is written outside the staging sibling.
 *
 * The builders are injected: the point of a warm hit is that no builder ran, and a real Vite or rolldown run would prove
 * the cache by rebuilding. `BUILD-ARTIFACTS.md` records the paired cold/warm numbers from the production builders.
 */

const layer = Layer.mergeAll(
  NodeServices.layer,
  layerNode,
  FetchHttpClient.layer,
  Digest.layerWebCrypto,
  Signature.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto)),
)

const encoder = new TextEncoder()

const sha256 = (bytes: Uint8Array) =>
  Effect.gen(function* () {
    const digest = yield* Digest.Digest
    return yield* digest.digestHex(Digest.sha256, bytes)
  })

const git = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(ChildProcess.make('git', [...args], { cwd, stdin: 'ignore' }))
      const [code, stderr] = yield* Effect.all([handle.exitCode, Stream.mkString(Stream.decodeText(handle.stderr))], { concurrency: 2 })
      if (Number(code) !== 0) return yield* Effect.die(`git ${args.join(' ')} exited ${code}: ${stderr.trim()}`)
    }),
  )

/** A throwaway checkout: the tree a bundle key hashes, and the one a build reads. */
const repository = (files: Readonly<Record<string, string>> = {}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-bundle-repo-' })
    const write = (file: string, text: string) =>
      Effect.gen(function* () {
        const full = path.join(root, file)
        yield* fs.makeDirectory(path.dirname(full), { recursive: true })
        yield* fs.writeFileString(full, text)
      })
    yield* write('package.json', '{"name":"fixture"}')
    yield* write('apps/web/src/main.ts', 'export const main = 1\n')
    for (const [file, text] of Object.entries(files)) yield* write(file, text)
    yield* git(root, ['init', '-q'])
    yield* git(root, ['add', '.'])
    yield* git(root, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'])

    return { root, write }
  })

/**
 * The R2 wire a deployed cache Worker answers: `GET`/`PUT /v8/artifacts/:key` behind a bearer token, one object per key.
 * Objects live in a `Ref`, so a case can truncate, delete or replace one and watch a reader refuse it.
 */
const wire = (token: string) =>
  Effect.gen(function* () {
    const objects = yield* Ref.make(new Map<string, Uint8Array>())
    const requests = yield* Ref.make<ReadonlyArray<string>>([])
    const context = yield* Layer.build(NodeHttpServer.layerTest)
    const url = yield* Effect.gen(function* () {
      yield* HttpServer.serveEffect(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          const key = new URL(request.url, 'http://cache.local').pathname.replace('/v8/artifacts/', '')
          yield* Ref.update(requests, seen => [...seen, `${request.method} ${key}`])
          if (request.headers['authorization'] !== `Bearer ${token}`) return HttpServerResponse.text('{"error":"unauthorized"}', { status: 401 })
          if (!/^[A-Za-z0-9._-]{1,200}$/u.test(key)) return HttpServerResponse.text('{"error":"not a cache key"}', { status: 404 })
          if (request.method === 'GET') {
            const stored = (yield* Ref.get(objects)).get(key)
            return stored === undefined ? HttpServerResponse.text('{"error":"missing"}', { status: 404 }) : HttpServerResponse.uint8Array(stored)
          }
          if (request.method === 'PUT') {
            const body = new Uint8Array(yield* request.arrayBuffer)
            yield* Ref.update(objects, seen => new Map(seen).set(key, body))
            return HttpServerResponse.text(JSON.stringify({ key }))
          }

          return HttpServerResponse.text('{"error":"method"}', { status: 405 })
        }),
      )
      return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
    }).pipe(Effect.provideContext(context))

    return { url, token, objects, requests }
  })

interface Home {
  readonly manifests: ReadonlyArray<Store>
  readonly blobs: ReadonlyArray<BlobStore>
}

/** One machine's cache: its own local directory, then the shared remote. Two homes share nothing but the wire. */
const home = (options: { readonly url: string; readonly token: string; readonly directory: string }): Home => ({
  manifests: [Stores.localStore(options.directory), Stores.httpStore({ url: options.url, token: options.token, team: 'notrecode', canWrite: true })],
  blobs: [localBlobs(options.directory), httpBlobs({ url: options.url, token: options.token, team: 'notrecode' })],
})

/** A builder that writes a known tree into the directory it is given, and records that it ran. */
const builder =
  (files: Readonly<Record<string, string>>, ran: Ref.Ref<number>, link?: { readonly name: string; readonly target: string }): RunBuild =>
  input =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      yield* Ref.update(ran, count => count + 1)
      for (const [file, text] of Object.entries(files)) {
        const full = path.join(input.outDir, file)
        yield* fs.makeDirectory(path.dirname(full), { recursive: true })
        yield* fs.writeFileString(full, text)
      }
      if (link !== undefined) yield* fs.symlink(link.target, path.join(input.outDir, link.name))
    }).pipe(Effect.orDie)

/** A builder that must never run: reaching it means a warm reader rebuilt from source. */
const forbidden: RunBuild = () => Effect.fail(new BundleFailed({ message: 'a warm reader spawned a builder', hint: 'restore from the cache' }))

/** Every file under a directory, keyed by its relative path with the sha256 of its bytes. */
const hashes = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const entries = new Map<string, string>()
    const walk = (relative: string): Effect.Effect<void, PlatformError.PlatformError, Digest.Digest> =>
      Effect.gen(function* () {
        for (const name of (yield* fs.readDirectory(path.join(directory, relative))).sort()) {
          const next = relative === '' ? name : `${relative}/${name}`
          const full = path.join(directory, next)
          if ((yield* fs.lstat(full)).type === 'Directory') yield* walk(next)
          else entries.set(next, yield* sha256(yield* fs.readFile(full)))
        }
      })
    yield* walk('')

    return entries
  })

const keyOf = (input: { readonly cwd: string; readonly lane: BundleLane }) =>
  Effect.gen(function* () {
    return yield* bundleKey({ lane: input.lane, cwd: input.cwd, tree: yield* readTree(input.cwd) })
  })

const scratch = (prefix: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    return yield* fs.makeTempDirectoryScoped({ prefix })
  })

const webFiles = {
  'index.html': '<!doctype html><title>notre</title>',
  'assets/app-9f2c.js': 'export const a = 1',
  'chunks/empty.js': '',
}

describe('bundle artifacts', () => {
  it.effect(
    'a cold run publishes a signed manifest and a warm home restores the same file hashes without building',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const repo = yield* repository()
          const remote = yield* wire('writer-token')
          const writerPair = yield* Stores.generateSigner()
          const writer = home({ url: remote.url, token: remote.token, directory: yield* scratch('notrecode-bundle-writer-') })
          const reader = home({ url: remote.url, token: remote.token, directory: yield* scratch('notrecode-bundle-reader-') })
          const writerSigner: Signer = Stores.signerFromSeed({ name: 'vibe-linux', seed: writerPair.seed })
          const trusted: TrustedKeys = { keys: [{ name: 'vibe-linux', publicKey: writerPair.publicKey }] }
          const outRoot = yield* scratch('notrecode-bundle-out-')
          const writerOut = path.join(outRoot, 'writer')
          const readerOut = path.join(outRoot, 'reader')
          const writerRan = yield* Ref.make(0)
          const readerRan = yield* Ref.make(0)

          const cold = yield* buildBundle({
            lane: 'web',
            cwd: repo.root,
            outDir: writerOut,
            manifests: writer.manifests,
            blobs: writer.blobs,
            trusted,
            signer: writerSigner,
            read: true,
            run: builder(webFiles, writerRan),
          })
          assert.isUndefined(cold.hit, 'nothing is stored for this tree yet')
          assert.isTrue(cold.built)
          assert.isTrue(cold.published)
          assert.strictEqual(yield* Ref.get(writerRan), 1)
          assert.strictEqual(cold.files, 3)
          assert.strictEqual(cold.source.length, 40, 'the manifest names the full source commit')
          assert.isTrue(cold.key.startsWith(`${artifactEpoch}-web-`), 'a key names its lane and epoch')

          const stored = yield* Ref.get(remote.objects)
          assert.include([...stored.keys()], cold.key, 'the manifest is on the wire under the artifact key')
          assert.strictEqual(stored.size, 4, 'three blobs and the manifest, nothing else')

          const warm = yield* buildBundle({
            lane: 'web',
            cwd: repo.root,
            outDir: readerOut,
            manifests: reader.manifests,
            blobs: reader.blobs,
            trusted,
            signer: undefined,
            read: true,
            run: forbidden,
          })
          assert.strictEqual(warm.hit, `http:${remote.url}`, 'a home with an empty local store reads the remote')
          assert.isFalse(warm.built, 'a hit never runs a builder')
          assert.strictEqual(warm.files, cold.files)
          assert.strictEqual(warm.downloadBytes, cold.uploadBytes, 'the reader transferred what the writer uploaded')
          assert.strictEqual(warm.source, cold.source)
          assert.strictEqual(yield* Ref.get(readerRan), 0)
          assert.deepStrictEqual(yield* hashes(readerOut), yield* hashes(writerOut), 'every file restores byte for byte')
          assert.isTrue(yield* fs.exists(path.join(readerOut, 'chunks/empty.js')), 'an empty file is a file, not an omission')

          const again = yield* buildBundle({
            lane: 'web',
            cwd: repo.root,
            outDir: path.join(outRoot, 'third'),
            manifests: reader.manifests,
            blobs: reader.blobs,
            trusted,
            signer: undefined,
            read: true,
            run: forbidden,
          })
          assert.match(again.hit ?? '', /^local:/u, 'the remote hit was copied into the local store')
        }),
      ).pipe(Effect.provide(layer)),
    60_000,
  )

  it.effect(
    'a source, toolchain or catalog edit is a different key, and the stale artifact is not restored',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const repo = yield* repository()
          const remote = yield* wire('token')
          const pair = yield* Stores.generateSigner()
          const signer = Stores.signerFromSeed({ name: 'm', seed: pair.seed })
          const trusted: TrustedKeys = { keys: [{ name: 'm', publicKey: pair.publicKey }] }
          const machine = home({ url: remote.url, token: remote.token, directory: yield* scratch('notrecode-bundle-home-') })
          const outRoot = yield* scratch('notrecode-bundle-out-')
          const ran = yield* Ref.make(0)
          const base = yield* keyOf({ cwd: repo.root, lane: 'web' })

          const published = yield* buildBundle({
            lane: 'web',
            cwd: repo.root,
            outDir: path.join(outRoot, 'first'),
            manifests: machine.manifests,
            blobs: machine.blobs,
            trusted,
            signer,
            read: true,
            run: builder(webFiles, ran),
          })
          assert.isTrue(published.published)

          yield* repo.write('apps/web/src/main.ts', 'export const main = 2\n')
          const edited = yield* keyOf({ cwd: repo.root, lane: 'web' })
          assert.notStrictEqual(edited.key, base.key, 'a tracked source edit moves the key')

          yield* repo.write('node_modules/.pnpm/lock.yaml', 'lockfileVersion: 9\n')
          const reinstalled = yield* keyOf({ cwd: repo.root, lane: 'web' })
          assert.notStrictEqual(reinstalled.key, edited.key, 'a different installed dependency tree moves the key')

          const cliBefore = yield* keyOf({ cwd: repo.root, lane: 'cli' })
          yield* repo.write('docs/site/src/generated/catalog-projection.json', '{"operations":[]}')
          const cliAfter = yield* keyOf({ cwd: repo.root, lane: 'cli' })
          assert.notStrictEqual(cliAfter.key, cliBefore.key, 'the catalog projection is an input, present or absent')
          assert.notStrictEqual((yield* keyOf({ cwd: repo.root, lane: 'web' })).key, cliBefore.key, 'the two lanes never share a key')

          const miss = yield* buildBundle({
            lane: 'web',
            cwd: repo.root,
            outDir: path.join(outRoot, 'second'),
            manifests: machine.manifests,
            blobs: machine.blobs,
            trusted,
            signer,
            read: true,
            run: builder(webFiles, ran),
          })
          assert.isUndefined(miss.hit, 'the artifact for the old source is not restored on the new tree')
          assert.isTrue(miss.built)
          assert.strictEqual(yield* Ref.get(ran), 2)
          assert.isTrue(yield* fs.exists(path.join(miss.outDir, 'index.html')))
        }),
      ).pipe(Effect.provide(layer)),
    60_000,
  )

  it.effect(
    'refuses a manifest with no trusted signer, another key or lane, another tree, or a body that does not match',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const repo = yield* repository()
          const remote = yield* wire('token')
          const writerPair = yield* Stores.generateSigner()
          const strangerPair = yield* Stores.generateSigner()
          const writer = Stores.signerFromSeed({ name: 'writer', seed: writerPair.seed })
          const stranger = Stores.signerFromSeed({ name: 'writer', seed: strangerPair.seed })
          const trusted: TrustedKeys = { keys: [{ name: 'writer', publicKey: writerPair.publicKey }] }
          const machine = home({ url: remote.url, token: remote.token, directory: yield* scratch('notrecode-bundle-home-') })
          const outRoot = yield* scratch('notrecode-bundle-out-')
          const localManifests = machine.manifests[0]
          const localBlobs = machine.blobs[0]
          assert.isDefined(localManifests)
          assert.isDefined(localBlobs)
          if (localManifests === undefined || localBlobs === undefined) return

          const html = encoder.encode('<h1>built</h1>')
          const script = encoder.encode('console.log(1)')
          const htmlDigest = yield* sha256(html)
          const scriptDigest = yield* sha256(script)
          yield* localBlobs.put(htmlDigest, html)
          yield* localBlobs.put(scriptDigest, script)

          /** A digest no store holds, one whose bytes do not hash to it, and one shorter than the manifest says. */
          const missingDigest = yield* sha256(encoder.encode('never uploaded'))
          const tamperedDigest = yield* sha256(encoder.encode('expected'))
          yield* localBlobs.put(tamperedDigest, encoder.encode('tamper'))
          const shortDigest = yield* sha256(encoder.encode('a longer body than what is stored'))
          yield* localBlobs.put(shortDigest, encoder.encode('short'))

          const inputs = yield* keyOf({ cwd: repo.root, lane: 'web' })
          const source = inputs.source
          const files = [
            { path: 'index.html', size: html.byteLength, digest: htmlDigest },
            { path: 'assets/app.js', size: script.byteLength, digest: scriptDigest },
          ]
          const good: BundleManifest = { version: 1, epoch: artifactEpoch, lane: 'web', key: inputs.key, source, files }
          const at = '2026-12-01T00:00:00.000Z'

          const post = (input: {
            readonly manifest: BundleManifest
            readonly entry?: Partial<Entry>
            readonly signer?: Signer
            /** Applied after signing, to prove a document whose bytes no longer match its signature. */
            readonly tamper?: (entry: Entry) => Entry
          }) =>
            Effect.gen(function* () {
              const unsigned = { ...manifestEntry({ manifest: input.manifest, millis: 7, at }), ...input.entry }
              const signed = yield* Stores.sign({ entry: unsigned, signer: input.signer ?? writer })
              const stored = input.tamper?.(signed) ?? signed
              yield* Effect.forEach(machine.manifests, target => target.put(stored), { discard: true })
            })

          const attempt = (destination: string) =>
            Effect.gen(function* () {
              const found = yield* localManifests.get(inputs.key)
              assert.isTrue(Option.isSome(found), 'the manifest is stored under the requested key')
              if (Option.isNone(found)) return yield* Effect.die('no manifest')
              return yield* restoreBundle({ key: inputs.key, lane: 'web', source, entry: found.value, blobs: machine.blobs, trusted, destination })
            })

          interface Rejection {
            readonly name: string
            readonly complains: RegExp
            readonly manifest?: (base: BundleManifest) => BundleManifest
            readonly entry?: Partial<Entry>
            readonly signer?: Signer
            readonly tamper?: (entry: Entry) => Entry
          }

          const cases: ReadonlyArray<Rejection> = [
            {
              name: 'no signature at all',
              complains: /no trusted key signed/u,
              tamper: entry => ({ ...entry, signature: undefined }),
            },
            { name: 'a key nobody trusts', complains: /no trusted key signed/u, signer: stranger },
            {
              name: 'another key',
              complains: /names key/u,
              manifest: base => ({ ...base, key: `${artifactEpoch}-web-${'0'.repeat(64)}` }),
              entry: { key: inputs.key },
            },
            { name: 'another lane', complains: /names lane/u, manifest: base => ({ ...base, lane: 'cli' }) },
            { name: 'another tree', complains: /source/u, manifest: base => ({ ...base, source: 'f'.repeat(40) }) },
            { name: 'another epoch', complains: /epoch/u, manifest: base => ({ ...base, epoch: 'bundle-v0' }) },
            { name: 'an empty file list', complains: /no files/u, manifest: base => ({ ...base, files: [] }) },
            {
              name: 'a path that leaves the directory',
              complains: /cannot name/u,
              manifest: base => ({ ...base, files: [{ ...files[0]!, path: '../escape.txt' }] }),
            },
            {
              name: 'an absolute path',
              complains: /cannot name/u,
              manifest: base => ({ ...base, files: [{ ...files[0]!, path: '/etc/passwd' }] }),
            },
            { name: 'a duplicated path', complains: /twice/u, manifest: base => ({ ...base, files: [files[0]!, files[0]!] }) },
            {
              name: 'a file under a file',
              complains: /a file and a directory/u,
              manifest: base => ({ ...base, files: [...files, { ...files[0]!, path: 'index.html/nested.js' }] }),
            },
            {
              name: 'a digest that is not a sha256',
              complains: /sha256/u,
              manifest: base => ({ ...base, files: [{ ...files[0]!, digest: 'nothex' }] }),
            },
            {
              name: 'more files than the cap',
              complains: /more than/u,
              manifest: base => ({
                ...base,
                files: Array.from({ length: bundleLimits.files + 1 }, (_, index) => ({ ...files[0]!, path: `f${index}.html` })),
              }),
            },
            {
              name: 'a file larger than the cap',
              complains: /larger than/u,
              manifest: base => ({ ...base, files: [{ ...files[0]!, size: bundleLimits.fileBytes + 1 }] }),
            },
            {
              name: 'a total above the cap',
              complains: /total/u,
              // Each file sits exactly at the per-file cap, so only their sum can refuse this manifest.
              manifest: base => ({
                ...base,
                files: Array.from({ length: Math.ceil(bundleLimits.totalBytes / bundleLimits.fileBytes) + 1 }, (_, index) => ({
                  ...files[0]!,
                  path: `f${index}.html`,
                  size: bundleLimits.fileBytes,
                })),
              }),
            },
            {
              name: 'a blob nobody uploaded',
              complains: /missing/u,
              manifest: base => ({ ...base, files: [{ path: 'index.html', size: html.byteLength, digest: missingDigest }] }),
            },
            {
              name: 'a blob whose bytes do not hash to its digest',
              complains: /digest/u,
              manifest: base => ({ ...base, files: [{ path: 'index.html', size: 6, digest: tamperedDigest }] }),
            },
            {
              name: 'a blob shorter than the manifest says',
              complains: /bytes/u,
              manifest: base => ({ ...base, files: [{ path: 'index.html', size: 400, digest: shortDigest }] }),
            },
            { name: 'another task in the entry', complains: /task/u, entry: { task: 'typecheck' } },
          ]

          interface Post {
            manifest: BundleManifest
            entry?: Partial<Entry>
            signer?: Signer
            tamper?: (entry: Entry) => Entry
          }

          for (const [index, scenario] of cases.entries()) {
            const destination = path.join(outRoot, `case-${index}`, 'dist')
            yield* fs.makeDirectory(path.dirname(destination), { recursive: true })
            const request: Post = { manifest: scenario.manifest?.(good) ?? good }
            if (scenario.entry !== undefined) request.entry = scenario.entry
            if (scenario.signer !== undefined) request.signer = scenario.signer
            if (scenario.tamper !== undefined) request.tamper = scenario.tamper
            yield* post(request)
            const outcome = yield* attempt(destination).pipe(
              Effect.map(restored => ({ ok: true as const, restored })),
              Effect.catchTag('BundleFailed', error => Effect.succeed({ ok: false as const, error })),
            )
            assert.isFalse(outcome.ok, `${scenario.name}: expected a refusal, and it restored ${JSON.stringify(outcome)}`)
            if (outcome.ok) continue
            assert.instanceOf(outcome.error, BundleFailed, scenario.name)
            assert.match(outcome.error.message, scenario.complains, scenario.name)
            assert.isFalse(yield* fs.exists(destination), `${scenario.name}: no destination is created`)
            assert.deepStrictEqual(yield* fs.readDirectory(path.dirname(destination)), [], `${scenario.name}: nothing is left behind`)
          }

          // The one manifest that does describe these bytes restores, so each refusal above was about its own fault.
          yield* post({ manifest: good })
          const restored = yield* attempt(path.join(outRoot, 'good', 'dist'))
          assert.strictEqual(restored.files, 2)
          assert.deepStrictEqual(
            yield* hashes(path.join(outRoot, 'good', 'dist')),
            new Map([
              ['assets/app.js', scriptDigest],
              ['index.html', htmlDigest],
            ]),
          )
        }),
      ).pipe(Effect.provide(layer)),
    60_000,
  )

  it.effect(
    'publishes nothing from a tree with an unhashed Vite env file or an output it cannot name, and still delivers the build',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const remote = yield* wire('token')
          const pair = yield* Stores.generateSigner()
          const signer = Stores.signerFromSeed({ name: 'm', seed: pair.seed })
          const trusted: TrustedKeys = { keys: [{ name: 'm', publicKey: pair.publicKey }] }
          const machine = home({ url: remote.url, token: remote.token, directory: yield* scratch('notrecode-bundle-home-') })
          const outRoot = yield* scratch('notrecode-bundle-out-')
          const ran = yield* Ref.make(0)

          const withEnv = yield* repository()
          yield* withEnv.write('apps/web/.env.local', 'VITE_API=https://example.invalid\n')
          const envOut = path.join(outRoot, 'env')
          const envBuild = yield* buildBundle({
            lane: 'web',
            cwd: withEnv.root,
            outDir: envOut,
            manifests: machine.manifests,
            blobs: machine.blobs,
            trusted,
            signer,
            read: true,
            run: builder(webFiles, ran),
          })
          assert.isFalse(envBuild.published, 'an unhashed Vite env file means the artifact cannot be reproduced')
          assert.isTrue(envBuild.built, 'the cold build still runs')
          assert.isTrue(
            envBuild.notes.some(note => note.includes('.env')),
            'and the note names what refused the upload',
          )
          assert.isTrue(yield* fs.exists(path.join(envOut, 'index.html')), 'the build keeps its real result')
          assert.deepStrictEqual([...(yield* Ref.get(remote.objects)).keys()], [], 'nothing reached the wire')

          const withLink = yield* repository()
          const linkOut = path.join(outRoot, 'link')
          const linkBuild = yield* buildBundle({
            lane: 'web',
            cwd: withLink.root,
            outDir: linkOut,
            manifests: machine.manifests,
            blobs: machine.blobs,
            trusted,
            signer,
            read: true,
            run: builder(webFiles, ran, { name: 'leak', target: '/etc/hostname' }),
          })
          assert.isFalse(linkBuild.published, 'a link is not a file the manifest can name')
          assert.isTrue(linkBuild.built)
          assert.isTrue(
            linkBuild.notes.some(note => note.includes('leak')),
            'the note names the entry that refused it',
          )
          assert.strictEqual(
            (yield* fs.lstat(path.join(linkOut, 'leak'))).type,
            'SymbolicLink',
            'the build keeps the output it produced, link and all, so the refusal only stopped the upload',
          )
        }),
      ).pipe(Effect.provide(layer)),
    60_000,
  )

  it.effect(
    'collects only ordinary files, sorted, and refuses the tree when one is not a file',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const directory = yield* scratch('notrecode-bundle-collect-')
          yield* fs.makeDirectory(path.join(directory, 'assets'), { recursive: true })
          yield* fs.writeFileString(path.join(directory, 'index.html'), '<h1>x</h1>')
          yield* fs.writeFileString(path.join(directory, 'assets/app.js'), 'let a=1')
          const files = yield* collectBundleFiles(directory)
          assert.deepStrictEqual(
            files.map(file => file.path),
            ['assets/app.js', 'index.html'],
            'relative, sorted, no leading slash',
          )
          assert.strictEqual(files[1]?.size, 10)
          assert.strictEqual(files[1]?.digest, yield* sha256(encoder.encode('<h1>x</h1>')))

          yield* fs.symlink('/etc/hostname', path.join(directory, 'assets/link'))
          const refused = yield* collectBundleFiles(directory).pipe(Effect.flip)
          assert.instanceOf(refused, BundleFailed)
          assert.match(refused.message, /assets\/link/u)
          assert.match(refused.hint, /regular files only/u)
        }),
      ).pipe(Effect.provide(layer)),
    30_000,
  )

  it.effect(
    'publishBundle uploads every blob by digest before the manifest, and names the bytes it moved',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const repo = yield* repository()
          const remote = yield* wire('token')
          const pair = yield* Stores.generateSigner()
          const signer = Stores.signerFromSeed({ name: 'm', seed: pair.seed })
          const trusted: TrustedKeys = { keys: [{ name: 'm', publicKey: pair.publicKey }] }
          const machine = home({ url: remote.url, token: remote.token, directory: yield* scratch('notrecode-bundle-home-') })
          const directory = yield* scratch('notrecode-bundle-publish-')
          yield* fs.writeFileString(path.join(directory, 'index.html'), '<h1>x</h1>')
          const files = yield* collectBundleFiles(directory)
          const inputs = yield* keyOf({ cwd: repo.root, lane: 'web' })
          const manifest: BundleManifest = { version: 1, epoch: artifactEpoch, lane: 'web', key: inputs.key, source: inputs.source, files }
          const published = yield* publishBundle({
            manifest,
            directory,
            manifests: machine.manifests,
            blobs: machine.blobs,
            signer,
            millis: 12,
            at: '2026-12-01T00:00:00.000Z',
          })
          assert.strictEqual(published.uploadBytes, 10)
          const stored = yield* Ref.get(remote.objects)
          assert.deepStrictEqual([...stored.keys()].sort(), [files[0]?.digest ?? '', inputs.key].sort(), 'the blob and the manifest, by digest')
          const remoteManifests = machine.manifests[1]
          assert.isDefined(remoteManifests)
          if (remoteManifests === undefined) return
          const found = yield* remoteManifests.get(inputs.key)
          assert.isTrue(Option.isSome(found))
          if (Option.isNone(found)) return
          assert.isTrue(yield* Stores.verify({ entry: found.value, trusted }), 'the manifest on the wire is signed by a trusted key')
          assert.strictEqual(found.value.task, 'bundle web')
        }),
      ).pipe(Effect.provide(layer)),
    30_000,
  )
})
