import { Schema } from 'effect'

const MiB = 1024 * 1024

/** `secret:ALIAS`, resolved server-side through the runtime's Secrets (`MAOCODE_SECRET_<ALIAS>` by default). */
const SecretRef = Schema.String.check(
  Schema.isPattern(/^secret:[A-Za-z0-9_]+$/, {
    message: 'the credential is a secret reference such as secret:R2_ACCESS_KEY_ID, never the credential itself',
  }),
)

/** Where R2 bytes live: `<endpoint>/<bucket>/<prefix><sha256 hex>`. */
const R2Options = Schema.Struct({
  /** The Cloudflare account id: the endpoint is `https://<accountId>.r2.cloudflarestorage.com`. Omit it when `endpoint` is set. */
  accountId: Schema.optionalKey(Schema.NonEmptyString),
  /** The S3 API endpoint, when it is not Cloudflare: `http://127.0.0.1:9000`, MinIO, another S3-compatible store. Default `https://<accountId>.r2.cloudflarestorage.com`. */
  endpoint: Schema.optionalKey(Schema.NonEmptyString),
  bucket: Schema.NonEmptyString,
  /** Key prefix inside the bucket. Default `artifacts/`. */
  prefix: Schema.optionalKey(Schema.NonEmptyString),
  /** The R2 access key id as a reference. Default none: `store: 'r2'` then fails setup with a hint. */
  accessKeyId: SecretRef,
  /** The R2 secret access key as a reference. */
  secretAccessKey: SecretRef,
})
export type R2Options = typeof R2Options.Type

/** The endpoint an `r2` store talks to: the configured one, else the account's Cloudflare URL, else undefined (setup says what is missing). */
export const r2Endpoint = (r2: R2Options): string | undefined =>
  r2.endpoint ?? (r2.accountId === undefined ? undefined : `https://${r2.accountId}.r2.cloudflarestorage.com`)

/** `plugins.builtin.artifacts.config`. Every bound has a default, so the plugin works with `{}`. */
export const ArtifactsOptions = Schema.Struct({
  /** Where bytes live: files under `<home>/artifacts` (default when the runtime gives a home), the SQLite database, or an R2 bucket. */
  store: Schema.optionalKey(Schema.Literals(['filesystem', 'sqlite', 'r2'])).annotate({
    description: 'Where bytes live: files under `<home>/artifacts` (default when the runtime gives a home), the SQLite database, or an R2 bucket.',
  }),
  /** The bucket `store: 'r2'` writes to. Its credentials are references, never values; the filesystem stays the default store. */
  r2: Schema.optionalKey(R2Options).annotate({
    description: "The bucket `store: 'r2'` writes to. Its credentials are references, never values; the filesystem stays the default store.",
  }),
  /** Largest single artifact in bytes. Default 20 MiB. */
  maxBytes: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1024 * MiB }))).annotate({
    description: 'Largest single artifact in bytes. Default 20 MiB.',
  }),
  /** Bytes all artifacts may take together; a put past it fails until `artifacts.prune` or a removal frees room. Default 2 GiB. */
  maxTotalBytes: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1024 * 1024 * MiB }))).annotate({
    description: 'Bytes all artifacts may take together; a put past it fails until `artifacts.prune` or a removal frees room. Default 2 GiB.',
  }),
  /** Days an unpinned artifact (a tool screenshot) is kept. Message attachments are pinned and kept. Default 30. */
  retentionDays: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 36_500 }))).annotate({
    description: 'Days an unpinned artifact (a tool screenshot) is kept. Message attachments are pinned and kept. Default 30.',
  }),
  /** Seconds a read handle from `artifacts.get` stays valid. Default 300. */
  handleTtlSeconds: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 10, maximum: 86_400 }))).annotate({
    description: 'Seconds a read handle from `artifacts.get` stays valid. Default 300.',
  }),
  /** Characters of a text attachment inlined into a model prompt. Default 50000. */
  maxInlineTextChars: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 2_000_000 }))).annotate({
    description: 'Characters of a text attachment inlined into a model prompt. Default 50000.',
  }),
  /** Images sent with one model request (the most recent ones); older images are described instead. Default 8. */
  maxImagesPerRequest: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 }))).annotate({
    description: 'Images sent with one model request (the most recent ones); older images are described instead. Default 8.',
  }),
  /** Let `url` sources reach loopback and private networks. Off by default: a model could otherwise probe the LAN. */
  allowPrivateUrls: Schema.optionalKey(Schema.Boolean).annotate({
    description: 'Let `url` sources reach loopback and private networks. Off by default: a model could otherwise probe the LAN.',
  }),
  /** Hosts, IP addresses or CIDR ranges a `url` source may reach although they are private (an intranet, a local dev server). */
  allowHosts: Schema.optionalKey(Schema.Array(Schema.String)).annotate({
    description: 'Hosts, IP addresses or CIDR ranges a `url` source may reach although they are private (an intranet, a local dev server).',
  }),
  /** Redirects a `url` source may follow; every hop passes the address guard. Default 5. */
  maxRedirects: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 20 }))).annotate({
    description: 'Redirects a `url` source may follow; every hop passes the address guard. Default 5.',
  }),
  /**
   * Let remote callers (MCP clients, transport tokens, relay devices: anyone but the installation's own participant and
   * local agents) attach files by `path`, inside the workspace root only, like agents. Off by default.
   */
  allowRemotePaths: Schema.optionalKey(Schema.Boolean).annotate({
    description:
      "Let remote callers (MCP clients, transport tokens, relay devices: anyone but the installation's own participant and local agents) attach files by `path`, inside the workspace root only, like agents. Off by default.",
  }),
  /** Seconds a `url` source may take to download. Default 15. */
  fetchTimeoutSeconds: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 600 }))).annotate({
    description: 'Seconds a `url` source may take to download. Default 15.',
  }),
  /**
   * Draw a stored `text/html` page or `text/vnd.mermaid` diagram as a sandboxed card under its `artifacts.put` tool row in
   * the web timeline. Default true. A diagram loads the pinned Mermaid build from jsDelivr inside the sandbox.
   */
  cards: Schema.optionalKey(Schema.Boolean).annotate({
    description:
      'Draw a stored `text/html` page or `text/vnd.mermaid` diagram as a sandboxed card under its `artifacts.put` tool row in the web timeline. Default true. A diagram loads the pinned Mermaid build from jsDelivr inside the sandbox.',
  }),
})
export type ArtifactsOptions = typeof ArtifactsOptions.Type

export const defaults = {
  maxBytes: 20 * MiB,
  maxTotalBytes: 2048 * MiB,
  retentionDays: 30,
  handleTtlSeconds: 300,
  maxInlineTextChars: 50_000,
  maxImagesPerRequest: 8,
  fetchTimeoutSeconds: 15,
  maxRedirects: 5,
} as const

export type ResolvedOptions = { readonly [K in keyof typeof defaults]: number } & {
  readonly allowPrivateUrls: boolean
  readonly allowRemotePaths: boolean
  readonly allowHosts: ReadonlyArray<string>
}

export const resolveOptions = (options: ArtifactsOptions): ResolvedOptions => ({
  maxBytes: options.maxBytes ?? defaults.maxBytes,
  maxTotalBytes: options.maxTotalBytes ?? defaults.maxTotalBytes,
  retentionDays: options.retentionDays ?? defaults.retentionDays,
  handleTtlSeconds: options.handleTtlSeconds ?? defaults.handleTtlSeconds,
  maxInlineTextChars: options.maxInlineTextChars ?? defaults.maxInlineTextChars,
  maxImagesPerRequest: options.maxImagesPerRequest ?? defaults.maxImagesPerRequest,
  fetchTimeoutSeconds: options.fetchTimeoutSeconds ?? defaults.fetchTimeoutSeconds,
  maxRedirects: options.maxRedirects ?? defaults.maxRedirects,
  allowPrivateUrls: options.allowPrivateUrls ?? false,
  allowRemotePaths: options.allowRemotePaths ?? false,
  allowHosts: options.allowHosts ?? [],
})
