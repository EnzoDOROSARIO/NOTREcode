#!/usr/bin/env node
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Host, layerNode } from '@notrecode/host'
import { Config, Console, Effect, FileSystem, Layer, Option, Path, Schema, Stdio } from 'effect'
import { Digest, SecureRandom, Signature } from 'effect/crypto'
import { FetchHttpClient } from 'effect/http'
import { type BundleLane, buildBundle, httpBlobs, lanes, localBlobs } from './bundle-artifacts.ts'
import { readSignerFile, signerFileOf, signerOf, type SignerFile, trustedKeysFile } from './keys.ts'
import { type Signer, Stores, TrustedKeys } from './store.ts'
import { CacheUrls } from './urls.ts'

const usage = `node tooling/cache/build-bundle.ts <web|cli> --out-dir <new-directory> [--no-read]

  Restore this tree's signed ${Object.keys(lanes).join(' or ')} bundle from the artifact cache, or build it in a staging
  directory and publish it. A hit verifies the signature, the manifest and every blob and renames the complete directory
  into <new-directory>, which must not exist yet. A miss builds there with the lane's production builder
  (${lanes.web.command.join(' ')} — ${lanes.cli.command.join(' ')}) and publishes only when the build passed, its inputs
  held still and no unhashed input (an untracked apps/web/.env*) could have changed it.

Environment: NOTRECODE_CACHE_DIR (default ~/.cache/notrecode/task-cache, artifacts under its bundle/ subdirectory),
NOTRECODE_CACHE_URLS (an ordered list, or NOTRECODE_CACHE_URL for one) + NOTRECODE_CACHE_TOKEN (+ NOTRECODE_CACHE_TEAM)
for remotes speaking Turborepo's /v8/artifacts/:hash API (manifests and blobs read from any endpoint that answers,
written to every one), NOTRECODE_CACHE_SIGNER_FILE for this machine's key, and NOTRECODE_CACHE_SIGNER +
NOTRECODE_CACHE_SIGNING_KEY to sign from the environment (CI). Without a key nothing is signed or uploaded.`

class BundleUsage extends Schema.TaggedError<BundleUsage>()('BundleUsage', { message: Schema.String, hint: Schema.String }) {}

const options = Config.all({
  home: Config.String('HOME').pipe(Config.withDefault('.')),
  dir: Config.String('NOTRECODE_CACHE_DIR').pipe(Config.withDefault('')),
  token: Config.String('NOTRECODE_CACHE_TOKEN').pipe(Config.withDefault('')),
  team: Config.String('NOTRECODE_CACHE_TEAM').pipe(Config.withDefault('notrecode')),
  signer: Config.String('NOTRECODE_CACHE_SIGNER').pipe(Config.withDefault('')),
  seed: Config.String('NOTRECODE_CACHE_SIGNING_KEY').pipe(Config.withDefault('')),
  signerFile: Config.String('NOTRECODE_CACHE_SIGNER_FILE').pipe(Config.withDefault('')),
})

const flag = (args: ReadonlyArray<string>, name: string) => {
  const at = args.indexOf(name)
  return at === -1 ? undefined : args[at + 1]
}

/**
 * This machine's signing key: the file `keygen` wrote, else the environment (CI signs with
 * `NOTRECODE_CACHE_SIGNER` + `NOTRECODE_CACHE_SIGNING_KEY`). Without either nothing is signed and nothing is uploaded, and
 * the build still lands where it was asked to.
 */
const signerFor = Effect.fn('cache bundle signer')(function* (
  config: { readonly home: string; readonly dir: string; readonly signer: string; readonly seed: string; readonly signerFile: string },
  path: Path.Path,
) {
  if (config.signer !== '' && config.seed !== '') return Stores.signerFromSeed({ name: config.signer, seed: config.seed }) satisfies Signer
  const file = config.signerFile === '' ? signerFileOf({ home: config.home, dir: config.dir, path }) : config.signerFile
  const stored = yield* readSignerFile(file).pipe(Effect.orElseSucceed(() => Option.none<SignerFile>()))

  return Option.isNone(stored) ? undefined : signerOf(stored.value)
})

/**
 * The stores a bundle client uses: this machine's own directory first (always the local copy), then one manifest store and
 * one blob store per endpoint, in list order. A read asks every endpoint and takes the first answer, a write lands on all
 * of them, so a fleet whose coordinator host moved keeps restoring and publishing either way.
 */
export const bundleStores = (input: {
  readonly directory: string
  readonly urls: ReadonlyArray<string>
  readonly token: string
  readonly team: string
  readonly canWrite: boolean
  readonly readTimeoutMs?: number | undefined
}) => ({
  manifests: [Stores.localStore(input.directory), ...CacheUrls.remoteStores(input)],
  blobs: [localBlobs(input.directory), ...input.urls.map(url => httpBlobs({ url, token: input.token, team: input.team }))],
})

const program = Effect.gen(function* () {
  const host = yield* Host
  const environment = yield* host.env
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const args = (yield* (yield* Stdio.Stdio).args).filter(arg => arg !== '--')
  const [named, ...rest] = args
  const lane: BundleLane | undefined = named === 'web' || named === 'cli' ? named : undefined
  if (lane === undefined) return yield* new BundleUsage({ message: named === undefined ? 'missing the lane to build' : `unknown lane ${named}`, hint: usage })
  const outDir = flag(rest, '--out-dir')
  if (outDir === undefined || outDir === '') return yield* new BundleUsage({ message: '--out-dir is required', hint: usage })
  const config = yield* options
  const signer = yield* signerFor(config, path)
  // The artifact namespace: manifests under `bundle/<aa>/<key>.json`, blobs under `bundle/blobs/`, never mixed with the
  // task cache's verdicts even when both live in one directory.
  const directory = config.dir === '' ? path.join(config.home, '.cache/notrecode/task-cache/bundle') : path.join(config.dir, 'bundle')
  const urls = yield* CacheUrls.cacheUrls({ environment })
  const { manifests, blobs } = bundleStores({
    directory,
    urls,
    token: config.token,
    team: config.team,
    canWrite: signer !== undefined,
    readTimeoutMs: CacheUrls.readTimeoutOf(environment),
  })
  const trustedText = yield* fs.readFileString(path.join(import.meta.dirname, trustedKeysFile)).pipe(
    Effect.mapError(
      () =>
        new BundleUsage({
          message: `no ${trustedKeysFile} beside this script`,
          hint: 'Run it from a reviewed checkout: the file a signature is checked against is committed next to tooling/cache.',
        }),
    ),
  )
  const trusted = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(TrustedKeys))(trustedText).pipe(
    Effect.mapError(
      () =>
        new BundleUsage({ message: `${trustedKeysFile} does not decode`, hint: 'Fix the file: it is a list of names and public keys, reviewed like code.' }),
    ),
  )
  const outcome = yield* buildBundle({
    lane,
    cwd: path.resolve(import.meta.dirname, '../..'),
    outDir: path.resolve(outDir),
    manifests,
    blobs,
    trusted,
    signer,
    read: !rest.includes('--no-read'),
  })
  yield* Console.log(JSON.stringify(outcome))
  for (const note of outcome.notes) yield* Console.error(note)
  yield* host.setExitCode(0)
})

const crypto = Layer.mergeAll(Digest.layerWebCrypto, Signature.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto)))

if (import.meta.main) {
  program.pipe(
    Effect.catchTag('BundleUsage', error =>
      Effect.gen(function* () {
        yield* Console.error(`${error.message}\n${error.hint}`)
        yield* (yield* Host).setExitCode(8)
      }),
    ),
    Effect.catchTag('BundleFailed', error =>
      Effect.gen(function* () {
        yield* Console.error(`${error.message}\n${error.hint}`)
        yield* (yield* Host).setExitCode(1)
      }),
    ),
    Effect.provide(Layer.mergeAll(NodeServices.layer, layerNode, FetchHttpClient.layer, crypto)),
    NodeRuntime.runMain,
  )
}
