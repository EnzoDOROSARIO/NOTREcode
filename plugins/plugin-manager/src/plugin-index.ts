import { KeyIdentities } from '@notrecode/federation/identity'
import { PluginTag } from '@notrecode/runtime-contracts/plugin-tag'
import { SettingsCategory } from '@notrecode/runtime-contracts/settings-category'
import { Clock, Duration, Effect, FileSystem, Option, Path, Ref, Schema } from 'effect'
import { HttpClient } from 'effect/http'
import { type MarketIndexStatus, type MarketSignature, MarketFeature } from './contracts.ts'
import { Store } from './store.ts'

/**
 * The public plugin catalog (marketplace-plan D7): one static `notrecode.catalog.json` in the NOTREcode repository, fetched over HTTPS, cached
 * under the installation home and joined into `plugins.catalog`. A failed fetch answers with the last copy, or with no
 * index at all: Discover never stops on the network. Each release may carry a did:key signature over its id, version,
 * source and integrity (D12); the verdict is shown, never enforced.
 */

const defaultUrl = 'https://raw.githubusercontent.com/astahmer/notrecode/main/plugins/plugin-manager/registry/notrecode.catalog.json'

const IndexScreenshot = Schema.Struct({ desktop: Schema.String, phone: Schema.optionalKey(Schema.String) })

/** One release as `notrecode.catalog.json` lists it. */
const IndexRelease = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  description: Schema.String,
  /** What `plugins.install` takes: `npm:<name>@<version>` (D8), `github:owner/repo#tag`, a tarball URL. */
  source: Schema.NonEmptyString,
  version: Schema.NonEmptyString,
  integrity: Schema.optionalKey(Schema.String),
  pitch: Schema.optionalKey(Schema.String),
  area: Schema.optionalKey(Schema.String),
  tags: Schema.optionalKey(Schema.Array(Schema.String)),
  icon: Schema.optionalKey(Schema.String),
  recommended: Schema.optionalKey(Schema.Boolean),
  useCases: Schema.optionalKey(Schema.Array(Schema.String)),
  features: Schema.optionalKey(Schema.Array(MarketFeature)),
  screenshots: Schema.optionalKey(Schema.Array(IndexScreenshot)),
  signature: Schema.optionalKey(Schema.Struct({ did: Schema.String, sig: Schema.String })),
  /** Where the plugin's own `notrecode.plugin.json` lives (its repository's raw URL), so a reader can check the index against it. */
  manifest: Schema.optionalKey(Schema.String),
})
type IndexRelease = typeof IndexRelease.Type

/** Entries decode one by one, so one malformed release costs that release, not the index. */
const IndexDocument = Schema.Struct({ version: Schema.Literal(1), plugins: Schema.Array(Schema.Json) })
const decodeDocument = Schema.decodeUnknownOption(Schema.fromJsonString(IndexDocument))
const decodeRelease = Schema.decodeUnknownOption(IndexRelease)
const isTag = Schema.is(PluginTag)
const isCategory = Schema.is(SettingsCategory)

const CacheFile = Schema.Struct({ url: Schema.String, fetchedAt: Schema.Number, text: Schema.String })
const decodeCache = Schema.decodeUnknownOption(Schema.fromJsonString(CacheFile))
const encodeCache = Schema.encodeSync(Schema.fromJsonString(CacheFile))

/** A release with its signature checked and its free-text fields narrowed to what the catalog shows. */
export interface IndexedRelease {
  readonly release: IndexRelease
  readonly area: SettingsCategory | null
  readonly tags: ReadonlyArray<PluginTag>
  readonly signature: MarketSignature
  readonly signer: string | null
}

interface IndexAnswer {
  readonly status: MarketIndexStatus
  readonly releases: ReadonlyArray<IndexedRelease>
}

/** The bytes a publisher signs: the four fields that pin what gets installed. */
const signedPayload = (release: Pick<IndexRelease, 'id' | 'version' | 'source' | 'integrity'>) => ({
  id: release.id,
  version: release.version,
  source: release.source,
  integrity: release.integrity ?? null,
})

const verified = Effect.fn('plugin index release verify')(function* (identities: KeyIdentities['Service'], release: IndexRelease) {
  const narrowed = {
    release,
    area: release.area !== undefined && isCategory(release.area) ? release.area : null,
    tags: (release.tags ?? []).filter(isTag),
  }
  if (release.signature === undefined) {
    const unsigned: IndexedRelease = { ...narrowed, signature: 'unsigned', signer: null }
    return unsigned
  }
  const holds = yield* identities.verify({ did: release.signature.did, payload: signedPayload(release), signature: release.signature.sig })

  const checked: IndexedRelease = holds
    ? { ...narrowed, signature: 'verified', signer: release.signature.did }
    : { ...narrowed, signature: 'mismatch', signer: null }
  return checked
})

/** Releases of one index text; `null` when the text is not an index at all. */
const parse = Effect.fn('plugin index parse')(function* (identities: KeyIdentities['Service'], text: string) {
  const document = decodeDocument(text)
  if (Option.isNone(document)) return null
  const decoded = document.value.plugins.map(each => decodeRelease(each))
  const releases = decoded.flatMap(each => (Option.isSome(each) ? [each.value] : []))
  const checked = yield* Effect.forEach(releases, release => verified(identities, release), { concurrency: 'unbounded' })

  return { releases: checked, skipped: decoded.length - releases.length }
})

/**
 * The copy of the default catalog this build carries (the repository file the default URL reads on main): what
 * Discover lists when the fetch fails and no copy was cached yet, so a first run offline still has the catalog.
 */
const bundled = Effect.promise(() => import('../registry/notrecode.catalog.json', { with: { type: 'json' } })).pipe(
  Effect.map(module => JSON.stringify(module.default)),
)

/** The releases one catalog text lists, signatures checked; `null` when the text is not a catalog. */
const releasesOf = Effect.fn('plugin catalog releases read')(function* (text: string) {
  return yield* parse(yield* KeyIdentities, text)
})

/** A screenshot the index links by URL rather than a file inside a package. */
const isRemote = (file: string) => /^https?:\/\//u.test(file)

const indexHint = 'Check the address in plugins.builtin.plugin-manager.config.catalog.url, or turn the catalog off with catalog.enabled: false.'

/** A failed fetch is not retried on every Discover keystroke: the next one waits this long, unless asked to refresh. */
const retryAfter = Duration.minutes(1)

const make = Effect.fn('plugin index make')(function* (options: {
  readonly home: string
  readonly url: string | null
  readonly maxAge: Duration.Duration
  readonly timeout: Duration.Duration
  readonly http: HttpClient.HttpClient
  readonly identities: KeyIdentities['Service']
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const cachePath = path.join(options.home, 'cache', 'plugin-index.json')
  const lastFailure = yield* Ref.make<number | null>(null)
  const client = HttpClient.filterStatusOk(options.http)

  const cached = fs.readFileString(cachePath).pipe(
    Effect.map(text => Option.getOrNull(decodeCache(text))),
    Effect.orElseSucceed(() => null),
  )

  const fetched = (url: string) =>
    client.get(url).pipe(
      Effect.flatMap(response => response.text),
      Effect.timeout(options.timeout),
      Effect.withSpan('plugin index fetch', { attributes: { url } }),
    )

  const answer = (
    state: MarketIndexStatus['state'],
    copy: { readonly url: string; readonly fetchedAt: number | null; readonly text: string },
    detail: string | null,
  ) =>
    Effect.gen(function* () {
      const parsed = yield* parse(options.identities, copy.text)

      if (parsed === null)
        return {
          status: {
            url: copy.url,
            state: 'unreachable' as const,
            fetchedAt: copy.fetchedAt,
            releases: 0,
            detail: `${copy.url} is not a plugin catalog (version 1). ${indexHint}`,
          },
          releases: [],
        }
      const skipped =
        parsed.skipped === 0
          ? null
          : `${parsed.skipped} entr${parsed.skipped === 1 ? 'y is' : 'ies are'} not the shape a catalog release has and are not listed.`
      return {
        status: {
          url: copy.url,
          state,
          fetchedAt: copy.fetchedAt,
          releases: parsed.releases.length,
          detail: [detail, skipped].filter(each => each !== null).join(' ') || null,
        },
        releases: parsed.releases,
      } satisfies IndexAnswer
    })

  const read = Effect.fn('plugin index read')(function* (input: { readonly refresh: boolean }) {
    const url = options.url
    if (url === null) return { status: { url: null, state: 'off' as const, fetchedAt: null, releases: 0, detail: null }, releases: [] } satisfies IndexAnswer
    const now = yield* Clock.currentTimeMillis
    const copy = yield* cached
    const usable = copy !== null && copy.url === url ? copy : null
    if (!input.refresh && usable !== null && now - usable.fetchedAt < Duration.toMillis(options.maxAge)) return yield* answer('fresh', usable, null)
    const failedAt = yield* Ref.get(lastFailure)
    const backingOff = !input.refresh && failedAt !== null && now - failedAt < Duration.toMillis(retryAfter)
    const text = backingOff ? Option.none<string>() : yield* fetched(url).pipe(Effect.option)
    if (Option.isSome(text)) {
      yield* Ref.set(lastFailure, null)
      const fresh = { url, fetchedAt: now, text: text.value }
      yield* fs
        .makeDirectory(path.dirname(cachePath), { recursive: true })
        .pipe(Effect.andThen(fs.writeFileString(cachePath, encodeCache(fresh))), Effect.ignore)
      return yield* answer('fresh', fresh, null)
    }
    if (!backingOff) yield* Ref.set(lastFailure, now)
    const why = `${url} did not answer.`
    if (usable !== null) return yield* answer('stale', usable, `${why} Showing the copy fetched earlier; Refresh fetches it again.`)
    if (url === defaultUrl)
      return yield* answer('stale', { url, fetchedAt: null, text: yield* bundled }, 'Showing the catalog this build carries; Refresh fetches it again.')

    return { status: { url, state: 'unreachable' as const, fetchedAt: null, releases: 0, detail: `${why} ${indexHint}` }, releases: [] } satisfies IndexAnswer
  })

  /** The largest screenshot served from the index: the same 2 MB a built-in's may weigh. */
  const screenshotBytes = 2 * 1024 * 1024
  const imageTypes = ['image/png', 'image/webp', 'image/jpeg'] as const

  /** One screenshot an index release names, fetched server-side so the browser never loads a remote URL. */
  const screenshot = Effect.fn('plugin index screenshot fetch')(function* (input: { readonly id: string; readonly file: string }) {
    const { releases } = yield* read({ refresh: false })
    const release = releases.find(each => each.release.id === input.id)
    const named = release?.release.screenshots?.some(pair => pair.desktop === input.file || pair.phone === input.file) === true
    if (!named || !isRemote(input.file))
      return yield* Store.failed(
        `${input.file} is not a screenshot the plugin catalog names for ${input.id}`,
        `Ask for one of the files \`notre plugins catalog --query ${input.id}\` lists under screenshots.`,
      )
    const response = yield* client
      .get(input.file)
      .pipe(Effect.mapError(() => Store.failed(`${input.file} did not answer`, 'Try again later, or open the plugin’s homepage.')))
    const declared = (response.headers['content-type'] ?? '').split(';')[0]?.trim() ?? ''
    const mediaType = imageTypes.find(each => each === declared)
    if (mediaType === undefined) return yield* Store.failed(`${input.file} is not a PNG, WebP or JPEG image`, 'Ask its author to link an image file.')
    const bytes = new Uint8Array(yield* response.arrayBuffer.pipe(Effect.mapError(() => Store.failed(`${input.file} broke off`, 'Try again later.'))))
    if (bytes.byteLength > screenshotBytes)
      return yield* Store.failed(`${input.file} is over 2 MB`, 'Ask its author for a smaller screenshot (2000×1250 PNG fits).')

    return { mediaType, bytes }
  })

  return { read, screenshot }
})

export class PluginIndex {
  static readonly defaultUrl = defaultUrl
  static readonly signedPayload = signedPayload
  static readonly isRemote = isRemote
  static readonly make = make
  static readonly bundled = bundled
  static readonly releasesOf = releasesOf
}
