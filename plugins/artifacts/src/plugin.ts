import { type Contribution, contribute, contributeEach, CurrentInvocation, definePlugin, invoke } from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp/contracts'
import { migrate } from '@maocode/storage-sqlite'
import { Clock, Context, Effect, FileSystem, Layer, Option, Path, Schema } from 'effect'
import { Digest, Mac, SecureRandom } from 'effect/crypto'
import { Base64 } from 'effect/encoding'
import { FetchHttpClient, HttpClient } from 'effect/http'
import { SqlClient } from 'effect/sql'
import { ArtifactStore, blobMigrations, type BlobStoreFailure, filesystemArtifactStore, sqliteArtifactStore } from './blob-store.ts'
import { catalogMigrations, makeCatalog } from './catalog.ts'
import {
  type Artifact,
  ArtifactHandleInvalid,
  ArtifactNotFound,
  ArtifactRejected,
  artifactsGet,
  artifactsList,
  artifactsOpen,
  artifactsPrune,
  artifactsPut,
  artifactsRemove,
  ArtifactStorageFailure,
  type ArtifactPutInput,
  artifactUri,
  operations,
} from './contracts.ts'
import { makeHandles } from './handles.ts'
import { modelsAttachments } from './model-attachments.ts'
import { ArtifactsOptions, resolveOptions } from './options.ts'
import { isTextual, sniffMediaType } from './sniff.ts'
import { loadSource } from './sources.ts'
import { threadsAttachments } from './thread-attachments.ts'

export interface ArtifactsPluginOptions extends ArtifactsOptions {
  /** Directory of the filesystem store. Given: `store` defaults to `filesystem`; omitted: to `sqlite`. */
  readonly root?: string | undefined
  /** What relative `path` sources resolve against: the project. Default: the process directory. */
  readonly baseDir?: string | undefined
  /** Mark the exposed operations with `exposeTools`. Needs the mcp plugin's `tools.exposed` in the generation. Default true. */
  readonly expose?: boolean | undefined
}

const dayMillis = 86_400_000

const blobFailure = (error: BlobStoreFailure) =>
  new ArtifactStorageFailure({
    message: `the artifact bytes could not be ${error.operation === 'write' ? 'written' : error.operation === 'read' ? 'read' : 'deleted'}: ${error.message}`,
    hint: 'check that the artifact store (plugins.builtin.artifacts.config.store) is reachable and writable, then retry',
  })

const notFound = (id: string) =>
  new ArtifactNotFound({ id, hint: 'List what is stored with artifacts.list; a removed or pruned artifact has to be attached again.' })

/** Contributes only when the target operation is in the generation: models, threads and mcp are optional here. */
const whenLoaded = (contribution: Contribution) =>
  contributeEach({ select: operation => operation.id === contribution.operationId, build: () => contribution.spec })

const exposures = exposeTools({
  name: 'artifacts',
  entries: [
    {
      _tag: 'Tool',
      operation: artifactsPut.id,
      title: 'Store a file',
      cli: { capabilities: [] },
      render: { _tag: 'Text', lines: ['{id}', { status: '{mediaType} · {size} bytes[[ · {name}]][[ · {pinned|yes:pinned}]][[ · expires {expiresAt|time}]]' }] },
    },
    {
      _tag: 'Tool',
      operation: artifactsGet.id,
      title: 'Show a stored file',
      cli: { positional: ['id'], capabilities: [] },
      render: {
        _tag: 'Text',
        lines: [
          '{artifact.id}',
          { status: '{artifact.mediaType} · {artifact.size} bytes[[ · {artifact.name}]][[ · thread {artifact.thread}]]' },
          { status: 'read handle: {handle.path} (until {handle.expiresAt|time})' },
          '[[{text}]]',
          { status: '{truncated|yes:clipped: pass --max-chars for more}' },
          '[[{base64}]]',
        ],
      },
    },
    {
      _tag: 'Tool',
      operation: artifactsList.id,
      title: 'Stored files',
      cli: { capabilities: [] },
      render: {
        _tag: 'Table',
        rows: 'artifacts',
        columns: [
          { label: 'ID', value: '{id|head:19}' },
          { label: 'TYPE', value: '{mediaType}' },
          { label: 'SIZE', value: '{size}' },
          { label: 'NAME', value: '{name|default:-}' },
          { label: 'KEPT', value: '{pinned|yes:pinned}[[{expiresAt|time}]]' },
        ],
        empty: 'no stored files; attach one with mao chat --attach <file> or mao artifacts put --path <file>',
        after: [{ status: '{@count} file(s), {totalBytes} bytes in total[[; more with --cursor {next}]]' }],
      },
    },
    {
      _tag: 'Tool',
      operation: artifactsRemove.id,
      destructive: true,
      title: 'Delete a stored file',
      cli: { positional: ['id'], capabilities: [] },
      render: { _tag: 'Text', lines: [{ status: 'removed {removed.id} ({removed.size} bytes)' }] },
    },
    {
      _tag: 'Tool',
      operation: artifactsPrune.id,
      destructive: true,
      title: 'Delete expired files',
      cli: { capabilities: [] },
      render: { _tag: 'Text', lines: [{ status: 'removed {removed} expired file(s), freed {freedBytes} bytes' }] },
    },
    { _tag: 'Internal', operation: artifactsOpen.id, reason: 'redeems a read handle for the HTTP route; callers use artifacts.get with include' },
  ],
})

/**
 * Content-addressed artifacts: bytes in a pluggable `ArtifactStore` (filesystem, SQLite blobs, or any layer a caller
 * provides, such as R2), metadata in SQLite. Also turns `messages.send` attachments into `AttachmentRef` parts and
 * resolves `artifact:` references in `models.invoke` requests, so images reach vision models and text is inlined.
 */
export const artifactsPlugin = (options: ArtifactsPluginOptions = {}) =>
  definePlugin({
    id: 'artifacts',
    version: '0.1.0',
    operations,
    setup: Effect.gen(function* () {
      const settings = resolveOptions(yield* Schema.decodeUnknownEffect(ArtifactsOptions)(configOf(options)))
      const sql = yield* SqlClient.SqlClient
      yield* migrate({ plugin: 'artifacts', migrations: catalogMigrations })
      const entries = makeCatalog(sql)
      const root = options.root
      const kind = options.store ?? (root === undefined ? 'sqlite' : 'filesystem')
      if (kind === 'sqlite') yield* migrate({ plugin: 'artifacts-blobs', migrations: blobMigrations })
      const provided = yield* Effect.serviceOption(ArtifactStore)
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const storeLayer: Layer.Layer<ArtifactStore> =
        kind === 'filesystem' && root !== undefined
          ? filesystemArtifactStore({ root }).pipe(Layer.provide(Layer.mergeAll(Layer.succeed(FileSystem.FileSystem, fs), Layer.succeed(Path.Path, path))))
          : sqliteArtifactStore.pipe(Layer.provide(Layer.succeed(SqlClient.SqlClient, sql)))
      const store = Option.isSome(provided) ? provided.value : Context.get(yield* Layer.build(storeLayer), ArtifactStore)
      const providedHttp = yield* Effect.serviceOption(HttpClient.HttpClient)
      const http = Option.isSome(providedHttp) ? providedHttp.value : Context.get(yield* Layer.build(FetchHttpClient.layer), HttpClient.HttpClient)
      const crypto = yield* Layer.build(Layer.mergeAll(Digest.layerWebCrypto, Mac.layerWebCrypto).pipe(Layer.provideMerge(SecureRandom.layerWebCrypto)))
      const digest = Context.get(crypto, Digest.Digest)
      const mac = Context.get(crypto, Mac.Mac)
      const keyBytes = yield* entries.handleKey(yield* Context.get(crypto, SecureRandom.SecureRandom).randomBytes(32))
      const handles = makeHandles({ key: yield* Effect.orDie(Mac.key(Mac.hmacSha256, keyBytes)), mac })
      const platform = Effect.provideService(FileSystem.FileSystem, fs)
      const withPath = Effect.provideService(Path.Path, path)

      const readBytes = (artifact: Artifact) =>
        store.read(artifact.id).pipe(
          Effect.mapError(blobFailure),
          Effect.flatMap(found =>
            Option.isSome(found)
              ? Effect.succeed(found.value)
              : Effect.fail(
                  new ArtifactStorageFailure({
                    message: `the bytes of ${artifact.id} are missing from the ${store.kind} store`,
                    hint: 'The file was deleted outside maocode: remove the entry with artifacts.remove and attach the file again.',
                  }),
                ),
          ),
        )

      const lookup = (id: string) => Effect.flatMap(entries.get(id), found => (found === undefined ? Effect.fail(notFound(id)) : Effect.succeed(found)))

      const prune = Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        const expired = yield* entries.expired(now)
        let freedBytes = 0
        for (const artifact of expired) {
          yield* entries.remove(artifact.id)
          yield* store.remove(artifact.id).pipe(Effect.mapError(blobFailure))
          freedBytes += artifact.size
        }
        return { removed: expired.length, freedBytes }
      }).pipe(Effect.withSpan('artifacts prune'))

      yield* prune.pipe(Effect.catchCause(cause => Effect.logWarning('artifacts: pruning expired artifacts at start failed; run artifacts.prune', cause)))

      const put = Effect.fn('artifacts put')(function* (input: ArtifactPutInput) {
        const loaded = yield* loadSource({
          input,
          maxBytes: settings.maxBytes,
          baseDir: options.baseDir,
          http,
          allowPrivateUrls: settings.allowPrivateUrls,
          fetchTimeoutSeconds: settings.fetchTimeoutSeconds,
        }).pipe(platform, withPath)
        const id = `sha256:${yield* digest.digestHex(Digest.sha256, loaded.bytes)}`
        const now = yield* Clock.currentTimeMillis
        const pinned = input.pinned === true
        const expiresAt = pinned ? null : now + (input.ttlSeconds === undefined ? settings.retentionDays * dayMillis : input.ttlSeconds * 1000)
        yield* Effect.annotateCurrentSpan({ 'artifact.id': id, 'artifact.size': loaded.bytes.length })
        const existing = yield* entries.get(id)
        if (existing !== undefined) {
          yield* entries.refresh({ id, pinned, expiresAt })
          // The bytes may have been lost outside maocode; writing again is idempotent.
          yield* store.write(id, loaded.bytes).pipe(Effect.mapError(blobFailure))
          return (yield* entries.get(id)) ?? existing
        }
        const total = yield* entries.totalBytes()
        if (total + loaded.bytes.length > settings.maxTotalBytes)
          return yield* new ArtifactRejected({
            reason: 'store-full',
            message: `storing ${loaded.bytes.length} bytes would exceed the ${settings.maxTotalBytes}-byte total (${total} used)`,
            hint: 'Run artifacts.prune, remove artifacts you no longer need (artifacts.list), or raise plugins.builtin.artifacts.config.maxTotalBytes.',
          })
        const invocation = yield* CurrentInvocation
        const artifact: Artifact = {
          id,
          uri: artifactUri(id),
          mediaType: sniffMediaType({ bytes: loaded.bytes, declared: loaded.declared, name: loaded.name }),
          size: loaded.bytes.length,
          name: loaded.name ?? null,
          createdAt: now,
          createdBy: { id: invocation.participant.id, kind: invocation.participant.kind },
          thread: input.thread ?? null,
          pinned,
          expiresAt,
        }
        // Bytes first: a crash between the two leaves an orphan blob (rewritten by the next put), never an entry without bytes.
        yield* store.write(id, loaded.bytes).pipe(Effect.mapError(blobFailure))
        yield* entries.insert(artifact)
        return artifact
      })

      const handleFor = (artifact: Artifact) =>
        Effect.gen(function* () {
          const expiresAt = (yield* Clock.currentTimeMillis) + settings.handleTtlSeconds * 1000
          const token = yield* handles.issue(artifact.id, expiresAt)
          return { token, path: `/artifacts/${encodeURIComponent(artifact.id)}?token=${encodeURIComponent(token)}`, expiresAt }
        })

      return [
        contribute(artifactsPut).impl({ name: 'store', strength: 'default', run: put }),
        contribute(artifactsGet).impl({
          name: 'store',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const artifact = yield* lookup(input.id)
              const handle = yield* handleFor(artifact)
              const include = input.include ?? 'none'
              if (include === 'none') return { artifact, handle, text: null, truncated: false, base64: null }
              const bytes = yield* readBytes(artifact)
              if (include === 'base64') return { artifact, handle, text: null, truncated: false, base64: Base64.encode(bytes) }
              const text = isTextual(artifact.mediaType) ? new TextDecoder().decode(bytes) : null
              const max = input.maxChars ?? settings.maxInlineTextChars
              return { artifact, handle, text: text === null ? null : text.slice(0, max), truncated: text !== null && text.length > max, base64: null }
            }),
        }),
        contribute(artifactsList).impl({
          name: 'store',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const limit = input.limit ?? 50
              const separator = input.cursor?.indexOf(':') ?? -1
              const after =
                input.cursor === undefined || separator < 0
                  ? undefined
                  : { createdAt: Number(input.cursor.slice(0, separator)), id: input.cursor.slice(separator + 1) }
              const rows = yield* entries.page({
                thread: input.thread,
                limit: limit + 1,
                after: after !== undefined && Number.isFinite(after.createdAt) ? after : undefined,
              })
              const artifacts = rows.slice(0, limit)
              const last = artifacts.at(-1)
              return { artifacts, next: rows.length > limit && last ? `${last.createdAt}:${last.id}` : null, totalBytes: yield* entries.totalBytes() }
            }),
        }),
        contribute(artifactsRemove).impl({
          name: 'store',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const artifact = yield* lookup(input.id)
              yield* entries.remove(artifact.id)
              yield* store.remove(artifact.id).pipe(Effect.mapError(blobFailure))
              return { removed: artifact }
            }).pipe(Effect.withSpan('artifacts remove')),
        }),
        contribute(artifactsPrune).impl({ name: 'store', strength: 'default', run: () => prune }),
        contribute(artifactsOpen).impl({
          name: 'store',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const valid = yield* handles.verify(input.id, input.token, yield* Clock.currentTimeMillis)
              if (!valid)
                return yield* new ArtifactHandleInvalid({
                  hint: 'The read handle expired or is not for this artifact: call artifacts.get again for a fresh one.',
                })
              const artifact = yield* lookup(input.id)
              return { artifact, bytes: yield* readBytes(artifact) }
            }),
        }),
        ...threadsAttachments({ put: input => invoke(artifactsPut, input) }).map(whenLoaded),
        ...modelsAttachments({
          get: id => invoke(artifactsGet, { id, include: 'base64' }),
          maxInlineTextChars: settings.maxInlineTextChars,
          maxImagesPerRequest: settings.maxImagesPerRequest,
        }).map(whenLoaded),
        ...(options.expose === false ? [] : [whenLoaded(exposures)]),
      ]
    }),
  })

/** The config fields only: `root`, `baseDir` and `expose` come from the runtime, not from config. */
const configOf = (options: ArtifactsPluginOptions): ArtifactsOptions => ({
  ...(options.store === undefined ? {} : { store: options.store }),
  ...(options.maxBytes === undefined ? {} : { maxBytes: options.maxBytes }),
  ...(options.maxTotalBytes === undefined ? {} : { maxTotalBytes: options.maxTotalBytes }),
  ...(options.retentionDays === undefined ? {} : { retentionDays: options.retentionDays }),
  ...(options.handleTtlSeconds === undefined ? {} : { handleTtlSeconds: options.handleTtlSeconds }),
  ...(options.maxInlineTextChars === undefined ? {} : { maxInlineTextChars: options.maxInlineTextChars }),
  ...(options.maxImagesPerRequest === undefined ? {} : { maxImagesPerRequest: options.maxImagesPerRequest }),
  ...(options.allowPrivateUrls === undefined ? {} : { allowPrivateUrls: options.allowPrivateUrls }),
  ...(options.fetchTimeoutSeconds === undefined ? {} : { fetchTimeoutSeconds: options.fetchTimeoutSeconds }),
})
