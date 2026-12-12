import { Option, Schema } from 'effect'

/**
 * The served page's kept credential: the browser session `POST /web/login` minted, kept per origin in `localStorage` so a
 * reload stays signed in. It is a credential, not page state: the page's sign-in writes it, Settings › Sign-out timer
 * records an extension in it, and Settings › Signed-in browsers reads the session's own id from it; the service worker
 * never caches it.
 */
const storageKey = 'notrecode.session'

const LoginParticipant = Schema.Struct({ id: Schema.String, kind: Schema.String })

/**
 * What this origin keeps: the token, who it acts as, the id of the session row it minted (which Settings › Signed-in
 * browsers hands to `web.revoke` so a device ends itself and nothing else) and when that session ends, which Settings ›
 * Sign-out timer extends through `web.extend`. Both are optional because a page signed in by an older server, or by a
 * build before these fields, still holds a working token, and the sections say what they do not know instead of guessing.
 */
const StoredSession = Schema.Struct({
  token: Schema.String,
  sessionId: Schema.optionalKey(Schema.String),
  participant: LoginParticipant,
  /** When this session ends, in milliseconds. Absent on a session an older build stored. */
  expiresAt: Schema.optionalKey(Schema.Int),
})
export type StoredSession = typeof StoredSession.Type

const decodeStored = Schema.decodeUnknownOption(Schema.fromJsonString(StoredSession))
const encodeStored = Schema.encodeSync(Schema.fromJsonString(StoredSession))

/** The login session this origin keeps: read, write, forget, and the two facts the Settings sections need. */
export class LoginStore {
  /** What this origin keeps, when it holds a session the schema still reads. */
  static stored(): Option.Option<StoredSession> {
    return decodeStored(globalThis.localStorage?.getItem(storageKey) ?? '')
  }

  static save(session: StoredSession): void {
    globalThis.localStorage?.setItem(storageKey, encodeStored(session))
  }

  static clear(): void {
    globalThis.localStorage?.removeItem(storageKey)
  }

  /**
   * Records the expiry an extension answered with, so Settings › Sign-out timer draws the new date at once. A stored
   * session that is gone (another tab signed out meanwhile) changes nothing.
   */
  static touch(expiresAt: number): void {
    const kept = LoginStore.stored()
    if (Option.isNone(kept)) return
    LoginStore.save({ ...kept.value, expiresAt })
  }

  /**
   * The id of the session this page signed in with, when the server answered one: Settings › Signed-in browsers passes
   * it to `web.revoke`, so a sign-out ends this browser only.
   */
  static ownSessionId(): Option.Option<string> {
    return Option.flatMap(LoginStore.stored(), session => Option.fromUndefinedOr(session.sessionId))
  }
}
