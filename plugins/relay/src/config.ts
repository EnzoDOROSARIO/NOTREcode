import { Schema } from 'effect'

/** `plugins.builtin.relay.config`. Off until `url` names a relay; `appUrl` is the page a pairing link opens. */
export const RelayOptions = Schema.Struct({
  /** The relay's WebSocket URL, such as `wss://relay.example.com` (a `@maocode/relay/node` relay or the Cloudflare one). */
  url: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^wss?:\/\//))),
  /** The web app a phone opens from the pairing link; the link fields travel in its fragment. */
  appUrl: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^https?:\/\//))),
  /** How long a pairing link stays valid. Default 600. */
  pairingTtlSeconds: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 30, maximum: 86_400 }))),
  /** Records per direction before the channel key ratchets. Default 2^20. */
  rekeyEvery: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 2 ** 32 }))),
  /** How often an open device session re-reads its revocation written by another process. Default 30. */
  revocationCheckSeconds: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3_600 }))),
})
export type RelayOptions = typeof RelayOptions.Type
