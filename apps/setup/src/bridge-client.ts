import {
  SetupApplied,
  SetupPreview,
  SetupSnapshot,
  StoredSecret,
  type SetupFailure,
  type SetupOperations,
  type StoredSecret as StoredSecretValue,
} from '@maocode/discover-ui/adapters'
import type { JsonValue } from '@maocode/discover-ui/catalog'
import { Effect, Option, Schema } from 'effect'

/**
 * The setup app's only way to change anything: the routes the local bridge exposes under /api/setup/ (apps/cli's
 * setup-web.ts). The CSRF token lives in this module's memory, never in a cookie the page could read, and every call
 * repeats it in x-maocode-csrf. Errors keep the bridge's own message and hint: nothing is rewritten into a generic
 * failure, so "review again" and "reload the page" stay different advice.
 */
const Refusal = Schema.Struct({ error: Schema.String, hint: Schema.String })
const Session = Schema.Struct({ csrf: Schema.String, expiresAt: Schema.Number })

const offline: SetupFailure = {
  message: 'the local setup bridge did not answer',
  hint: 'Check that the terminal running mao setup --web is still open, then reload this page.',
}

const mismatch: SetupFailure = {
  message: 'the setup bridge answered a shape this page does not expect',
  hint: 'Reload the page; it was built against a different version of the bridge.',
}

/** A network call whose rejection means the bridge is gone, never a defect: the page shows the recovery, not a stack. */
const attempt = <A>(run: () => Promise<A>) => Effect.tryPromise({ try: run, catch: cause => ({ ...offline, message: offline.message + ': ' + String(cause) }) })

/**
 * One call to the bridge, always with `globalThis` as the receiver: `fetch` brand-checks its receiver, so a call that
 * reached it through an object (`options.fetch(...)`) or detached would fail before the request left the page.
 */
const send = (fetch: typeof globalThis.fetch, route: string, init: RequestInit) => fetch.call(globalThis, '/api/setup/' + route, init)

/** The refusal the bridge sent, or a failure that names the status when the body is not one this page knows. */
const refusalOf = (status: number, answer: JsonValue): SetupFailure => {
  const refusal = Schema.decodeUnknownOption(Refusal)(answer)
  return Option.isSome(refusal)
    ? { message: refusal.value.error, hint: refusal.value.hint }
    : { message: 'the setup bridge answered ' + status, hint: 'Reload this page; the terminal running mao setup --web shows the cause.' }
}

const post = (fetch: typeof globalThis.fetch, route: string, body: JsonValue, csrf: string | undefined) =>
  Effect.gen(function* () {
    const headers = { 'content-type': 'application/json' }
    if (csrf !== undefined) Object.assign(headers, { 'x-maocode-csrf': csrf })
    const response = yield* attempt(() => send(fetch, route, { method: 'POST', credentials: 'same-origin', headers, body: JSON.stringify(body) }))
    const answer: JsonValue = yield* attempt(() => response.json())
    if (!response.ok) return yield* Effect.fail(refusalOf(response.status, answer))
    return answer
  })

/** Trade the URL fragment's one-use bootstrap token for a session: the only call a fresh page makes without a CSRF. */
const exchangeSession = (options: { readonly fetch: typeof globalThis.fetch; readonly bootstrap: string }) =>
  Effect.gen(function* () {
    const answer = yield* post(options.fetch, 'session', { bootstrap: options.bootstrap }, undefined)
    return yield* Effect.mapError(Schema.decodeUnknownEffect(Session)(answer), () => mismatch)
  })

/** The routes, as the shared components' injected operations. */
const bridgeClient = (options: { readonly fetch: typeof globalThis.fetch; readonly csrf: string }): SetupOperations => ({
  state: () =>
    Effect.gen(function* () {
      // The bridge asks every call after the exchange for the CSRF token, reads included: a read still reveals this
      // installation's configuration, so it is not anonymous.
      const response = yield* attempt(() =>
        send(options.fetch, 'state', { method: 'GET', credentials: 'same-origin', headers: { 'x-maocode-csrf': options.csrf } }),
      )
      const answer: JsonValue = yield* attempt(() => response.json())
      if (!response.ok) return yield* Effect.fail(refusalOf(response.status, answer))
      return yield* Effect.mapError(Schema.decodeUnknownEffect(SetupSnapshot)(answer), () => mismatch)
    }),
  review: request =>
    Effect.flatMap(post(options.fetch, 'review', request, options.csrf), answer =>
      Effect.mapError(Schema.decodeUnknownEffect(SetupPreview)(answer), () => mismatch),
    ),
  apply: planId =>
    Effect.flatMap(post(options.fetch, 'apply', { planId }, options.csrf), answer =>
      Effect.mapError(Schema.decodeUnknownEffect(SetupApplied)(answer), () => mismatch),
    ),
  saveSecret: secret =>
    Effect.flatMap(post(options.fetch, 'secrets', secret, options.csrf), answer =>
      Effect.mapError(Schema.decodeUnknownEffect(StoredSecret)(answer), () => mismatch),
    ),
  finish: () =>
    Effect.gen(function* () {
      const response = yield* attempt(() =>
        send(options.fetch, 'session', { method: 'DELETE', credentials: 'same-origin', headers: { 'x-maocode-csrf': options.csrf } }),
      )
      if (!response.ok) {
        const answer: JsonValue = yield* attempt(() => response.json())
        return yield* Effect.fail(refusalOf(response.status, answer))
      }
      return undefined
    }),
})

/** A stored key as the page reports it: the alias, the reference a config value uses, and the store. Never the value. */
const storedLine = (stored: StoredSecretValue) => 'stored ' + stored.alias + ' as ' + stored.reference + ' in ' + stored.store

/**
 * One official CLI login the kernel detected on this machine. The directory it lives in stays on the bridge: a profile
 * path is a credential path, so the row is what the CLI is, whether an account can use it, and the hint for next.
 */
const SetupLogin = Schema.Struct({
  kind: Schema.String,
  adoptable: Schema.Boolean,
  account: Schema.NullOr(Schema.String),
  hint: Schema.String,
})
export type SetupLogin = typeof SetupLogin.Type

/** An account as this page lists it: what it is called and what it runs, never a secret reference or a profile path. */
const SetupAccount = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  displayName: Schema.String,
  enabled: Schema.Boolean,
  /** The last `accounts.status` reading, or null before the first one. */
  auth: Schema.NullOr(Schema.String),
})

/** `GET accounts`: the CLI logins on this machine, the ones no account uses yet, and the accounts that exist. */
export const SetupLogins = Schema.Struct({
  logins: Schema.Array(SetupLogin),
  pending: Schema.Int,
  settled: Schema.Boolean,
  accounts: Schema.Array(SetupAccount),
})
export type SetupLogins = typeof SetupLogins.Type

/** What adopting one login answered: the account ids it created, and the reason a login was passed over. */
const SetupAdopted = Schema.Struct({ adopted: Schema.Array(Schema.String), skipped: Schema.Array(Schema.String) })

/**
 * The Accounts step's two routes, apart from `SetupOperations`: adopting a login is this flow's own step, while the
 * shared operations (config, profiles, secrets) are what the Discover components drive in the app and in the browser.
 */
const loginsClient = (options: { readonly fetch: typeof globalThis.fetch; readonly csrf: string }) => ({
  read: () =>
    Effect.gen(function* () {
      const response = yield* attempt(() =>
        send(options.fetch, 'accounts', { method: 'GET', credentials: 'same-origin', headers: { 'x-maocode-csrf': options.csrf } }),
      )
      const answer: JsonValue = yield* attempt(() => response.json())
      if (!response.ok) return yield* Effect.fail(refusalOf(response.status, answer))
      return yield* Effect.mapError(Schema.decodeUnknownEffect(SetupLogins)(answer), () => mismatch)
    }),
  adopt: (id: string) =>
    Effect.flatMap(post(options.fetch, 'accounts/adopt', { id }, options.csrf), answer =>
      Effect.mapError(Schema.decodeUnknownEffect(SetupAdopted)(answer), () => mismatch),
    ),
})

/** The local bridge as one namespace: the session exchange, the routes, and the one line a stored key becomes. */
export class SetupBridge {
  static readonly exchange = exchangeSession
  static readonly client = bridgeClient
  static readonly logins = loginsClient
  static readonly storedLine = storedLine
}
