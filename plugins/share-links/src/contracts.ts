import { defineOperation } from '@notrecode/kernel/operation'
import { participantKinds } from '@notrecode/kernel/vocabulary'
import { Schema } from 'effect'

/**
 * Read-only public links to a thread (VISION §5.13), adapted from `@dshfiles/thread-share` (MIT): the README's behavior
 * spec without the tunnel. A link is one token, optionally passphrase-protected and expiring; the page is plain
 * server-rendered HTML, text only, with credentials and home paths redacted, served behind a strict CSP.
 */

const Millis = Schema.Int
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

/** A link either reads the thread when it is opened (`live`) or the messages kept when it was created (`snapshot`). */
export const ShareLinkMode = Schema.Literals(['live', 'snapshot'])
export type ShareLinkMode = typeof ShareLinkMode.Type

/** `text` shares only message text; `text-and-tool-names` adds one `used tool <name>` line, never the call's input. */
export const ShareLinkInclude = Schema.Literals(['text', 'text-and-tool-names'])
export type ShareLinkInclude = typeof ShareLinkInclude.Type

/** Who created the link: the id and kind, never its delegation chain or installation. */
export const ShareCreator = Schema.Struct({ id: Schema.String, kind: Schema.Literals(participantKinds) })
export type ShareCreator = typeof ShareCreator.Type

/** What a caller may see of a link. Never the token, never its hash, never the passphrase hash. */
export const ShareLink = Schema.Struct({
  id: Schema.String,
  thread: Schema.String,
  mode: ShareLinkMode,
  include: ShareLinkInclude,
  /** A passphrase is required before the page renders. */
  protected: Schema.Boolean,
  createdBy: ShareCreator,
  createdAt: Millis,
  expiresAt: Schema.NullOr(Millis),
  revokedAt: Schema.NullOr(Millis),
  /** Pages served: a live page's own refreshes are not views. */
  views: Count,
  lastViewedAt: Schema.NullOr(Millis),
})
export type ShareLink = typeof ShareLink.Type

/** Why a share-links call failed; the page itself answers 404 for every unavailable link. */
const ShareLinksReason = Schema.Literals(['not-found', 'forbidden', 'invalid', 'storage'])
type ShareLinksReason = typeof ShareLinksReason.Type

export class ShareLinksFailure extends Schema.TaggedError<ShareLinksFailure>()('ShareLinksFailure', {
  reason: ShareLinksReason,
  message: Schema.String,
  hint: Schema.String,
}) {}

export const shareLinksCreate = defineOperation({
  id: 'shareLinks.create',
  kind: 'mutation',
  description:
    "Create a read-only public link to a thread's messages: text only, credentials and home paths redacted, optionally protected by a passphrase and an expiry. The link is shown once. Runs only when the user asked.",
  input: Schema.Struct({
    thread: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
    /** `live` (default) reads the thread each time the page opens; `snapshot` freezes the latest messages now. */
    mode: Schema.optionalKey(ShareLinkMode),
    /** `text` (default) shares message text only; `text-and-tool-names` also names the tools a message called. */
    include: Schema.optionalKey(ShareLinkInclude),
    /** At least 8 characters; hashed with PBKDF2-SHA256 and never stored or logged in the clear. */
    passphrase: Schema.optionalKey(Schema.String.check(Schema.isMinLength(8), Schema.isMaxLength(256))),
    expiresInHours: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 8760 }))),
  }),
  output: Schema.Struct({ share: ShareLink, token: Schema.String, path: Schema.String }),
  error: ShareLinksFailure,
})

export const shareLinksList = defineOperation({
  id: 'shareLinks.list',
  kind: 'query',
  description:
    "A thread's share links, or every link when `thread` is omitted; revoked and expired ones are left out unless `includeInactive` is true. Never returns a token. Read-only.",
  input: Schema.Struct({
    thread: Schema.optionalKey(Schema.String),
    includeInactive: Schema.optionalKey(Schema.Boolean),
  }),
  output: Schema.Array(ShareLink),
  error: ShareLinksFailure,
})

export const shareLinksRevoke = defineOperation({
  id: 'shareLinks.revoke',
  kind: 'mutation',
  description: 'Turns the link off at once for every viewer and deletes its snapshot; cannot be undone (create a new link). Runs only when the user asked.',
  input: Schema.Struct({ id: Schema.String.check(Schema.isMinLength(1)), confirm: Schema.Literal(true) }),
  output: ShareLink,
  error: ShareLinksFailure,
})

/** The HTTP status a viewer sees; 303 is the passphrase grant redirect, 429 a rate limit. */
const ShareOpenStatus = Schema.Literals([200, 303, 401, 404, 429])
type ShareOpenStatus = typeof ShareOpenStatus.Type

export const ShareOpenResult = Schema.Struct({
  status: ShareOpenStatus,
  /** The full HTML page for 200, 401, 404 and 429; empty for 303. */
  html: Schema.String,
  /** The new passphrase grant, only on a 303; never stored server-side beyond the share's own record. */
  grant: Schema.NullOr(Schema.String),
  /** How long the grant lasts, for the `Set-Cookie` the route writes. */
  grantMaxAgeSeconds: Count,
  /** Seconds to wait before trying again, only on a 429. */
  retryAfterSeconds: Schema.NullOr(Count),
})
export type ShareOpenResult = typeof ShareOpenResult.Type

export const shareLinksOpen = defineOperation({
  id: 'shareLinks.open',
  kind: 'mutation',
  description:
    'Render one page of a share link: the thread read as its creator, redacted, or the passphrase form, or the same 404 for unknown, expired and revoked links. Runs only when a viewer opens a share link (the /share/ route).',
  input: Schema.Struct({
    token: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
    /** The viewer's address, for the per-minute view limit; `unknown` when the transport has none. */
    client: Schema.String,
    passphrase: Schema.optionalKey(Schema.String),
    /** The `notre_share` cookie's grant, from an earlier 303. */
    grant: Schema.optionalKey(Schema.String),
    /** The live page's own meta refresh: rendered, never counted as a view. */
    refresh: Schema.optionalKey(Schema.Boolean),
  }),
  output: ShareOpenResult,
  error: ShareLinksFailure,
})

export const operations = [shareLinksCreate, shareLinksList, shareLinksRevoke, shareLinksOpen] as const

/** `plugins.builtin.share-links.config`. Every bound has a default, so the plugin works with `{}`. */
export const ShareLinksOptions = Schema.Struct({
  /** PBKDF2-SHA256 rounds for a new passphrase hash; an existing hash keeps verifying under its own cost. Default 600 000. */
  passphraseIterations: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 10_000_000 }))).annotate({
    description: 'PBKDF2-SHA256 rounds for a new passphrase hash; an existing hash keeps verifying under its own cost. Default 600 000.',
  }),
  /** Newest messages a page shows (live and snapshot alike). Default 200. */
  maxMessages: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 }))).annotate({
    description: 'Newest messages a page shows (live and snapshot alike). Default 200.',
  }),
  /** Characters shown per message before it is clipped. Default 8 000. */
  maxChars: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 1_000_000 }))).annotate({
    description: 'Characters shown per message before it is clipped. Default 8 000.',
  }),
  /** Page opens one viewer address may make a minute. Default 120. */
  viewsPerMinute: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100_000 }))).annotate({
    description: 'Page opens one viewer address may make a minute. Default 120.',
  }),
  /** Wrong passphrases one link accepts per 15 minutes before it answers 429. Default 5. */
  wrongPassphrasesPer15Minutes: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100_000 }))).annotate({
    description: 'Wrong passphrases one link accepts per 15 minutes before it answers 429. Default 5.',
  }),
})
export type ShareLinksOptions = typeof ShareLinksOptions.Type

const shareLinksDefaults = {
  passphraseIterations: 600_000,
  maxMessages: 200,
  maxChars: 8_000,
  viewsPerMinute: 120,
  wrongPassphrasesPer15Minutes: 5,
} as const

export interface ResolvedShareLinksOptions {
  readonly passphraseIterations: number
  readonly maxMessages: number
  readonly maxChars: number
  readonly viewsPerMinute: number
  readonly wrongPassphrasesPer15Minutes: number
}

export const resolveShareLinksOptions = (options: ShareLinksOptions): ResolvedShareLinksOptions => ({
  passphraseIterations: options.passphraseIterations ?? shareLinksDefaults.passphraseIterations,
  maxMessages: options.maxMessages ?? shareLinksDefaults.maxMessages,
  maxChars: options.maxChars ?? shareLinksDefaults.maxChars,
  viewsPerMinute: options.viewsPerMinute ?? shareLinksDefaults.viewsPerMinute,
  wrongPassphrasesPer15Minutes: options.wrongPassphrasesPer15Minutes ?? shareLinksDefaults.wrongPassphrasesPer15Minutes,
})
