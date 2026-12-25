import { Schema } from 'effect'

/** The holder's data shapes. The web page loads them through `contracts.ts`, so the calls themselves stay in `protocol.ts` with `effect/rpc`. */

export const KeyName = Schema.String.check(Schema.isPattern(/^[A-Za-z_][A-Za-z0-9_]*$/), Schema.isMaxLength(120))
export const Text = Schema.String.check(Schema.isMaxLength(200))
/** Printable ASCII: a header value from a caller never carries a line break. */
const HeaderText = Schema.String.check(Schema.isPattern(/^[\x20-\x7e]+$/), Schema.isMaxLength(200))

/** DELETE is missing on purpose: it waits for a person's yes per call, which the holder cannot ask yet. */
export const KeyMethod = Schema.Literals(['GET', 'HEAD', 'POST', 'PUT', 'PATCH'])

export const KeyGrant = Schema.Struct({
  /** The one origin the key is sent to: `https://api.example.com`. */
  origin: Text,
  methods: Schema.Array(KeyMethod).check(Schema.isMinLength(1)),
  /** Allowed paths; `*` stands for exactly one segment. */
  paths: Schema.Array(Text).check(Schema.isMinLength(1)),
  perMinute: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 6_000 })),
  /** The request header that carries the key, and the text before it (`Bearer `). */
  header: Text,
  prefix: Schema.String.check(Schema.isMaxLength(40)),
})
export type KeyGrant = typeof KeyGrant.Type

export const KeyUse = Schema.Struct({
  id: Schema.String,
  at: Schema.Int,
  key: Schema.String,
  /** Who asked, as the calling program says it: the holder cannot check it. */
  run: Schema.String,
  method: Schema.String,
  host: Schema.String,
  /** Without the query, which can hold anything. */
  path: Schema.String,
  /** `sent` is written before the request leaves, `answered` or `refused` once it is over. */
  outcome: Schema.Literals(['sent', 'answered', 'refused']),
  status: Schema.NullOr(Schema.Int),
  reason: Schema.NullOr(Schema.String),
})
export type KeyUse = typeof KeyUse.Type

export class KeyRequestRefused extends Schema.TaggedError<KeyRequestRefused>()('KeyRequestRefused', {
  reason: Schema.Literals(['holder-missing', 'stopped', 'unknown-key', 'not-allowed', 'too-many', 'unreachable', 'redirect', 'answer-withheld', 'storage']),
  message: Schema.String,
  hint: Schema.String,
}) {}

export const KeyRequest = Schema.Struct({
  key: KeyName,
  method: KeyMethod,
  url: Schema.String.check(Schema.isMaxLength(4_000)).annotate({ description: 'The full `https://` address, query included.' }),
  accept: Schema.optionalKey(HeaderText),
  contentType: Schema.optionalKey(HeaderText),
  body: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1_000_000))),
})

export const KeyAnswer = Schema.Struct({
  status: Schema.Int,
  contentType: Schema.NullOr(Schema.String),
  /** The answer's text, with the key replaced by `[redacted:NAME]` wherever the service repeated it. */
  body: Schema.String,
})
export type KeyAnswer = typeof KeyAnswer.Type

export const KeyOverview = Schema.Struct({
  stopped: Schema.Boolean,
  keys: Schema.Array(Schema.Struct({ name: KeyName, grant: KeyGrant })),
  /** Newest first. */
  uses: Schema.Array(KeyUse),
})
