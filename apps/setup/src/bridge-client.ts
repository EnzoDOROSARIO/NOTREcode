import {
  SetupApplied,
  SetupBridgeFailure,
  SetupPreview,
  SetupSnapshot,
  StoredSecret,
  type SetupFailure,
  type SetupOperations,
  type StoredSecret as StoredSecretValue,
} from '@maocode/discover-ui/adapters'
import { Cause, Effect, Option, Schema } from 'effect'
import { HttpClient, HttpClientRequest, HttpClientResponse } from 'effect/http'

/**
 * The setup app's only way to change anything: the routes the local bridge exposes under /api/setup/ (apps/cli's
 * setup-web.ts). The CSRF token lives in this module's memory, never in a cookie the page could read, and every call
 * repeats it in x-maocode-csrf. Errors keep the bridge's own message and hint: nothing is rewritten into a generic
 * failure, so "review again" and "reload the page" stay different advice.
 *
 * The transport is the `HttpClient` the page provides (`FetchHttpClient.layer` at main.ts), so every answer is decoded
 * at the boundary by the schema of the route it came from: a proxy or a dev server answering HTML used to reach a
 * route as an unchecked JSON value, and the reader then saw the parser's own words.
 */
const Refusal = Schema.Struct({ error: Schema.String, hint: Schema.String })
const Session = Schema.Struct({ csrf: Schema.String, expiresAt: Schema.Number })

/** The routes this page calls, relative to the base it was served from. */
type Route = 'session' | 'state' | 'review' | 'apply' | 'secrets' | 'accounts' | 'accounts/adopt'

interface Transport {
  /** The page's own /api/setup/: every route resolves against the address the page was served from. */
  readonly base: URL
}

/** One line for what went wrong, which is the cause's own words when it has them. */
const said = (cause: unknown): string =>
  typeof cause === 'object' && cause !== null && 'message' in cause && typeof cause.message === 'string' ? cause.message : String(cause)

/** A call whose rejection means the bridge is gone, never a defect: the page shows the recovery, not a stack. */
const offline = (route: Route, cause: unknown) =>
  new SetupBridgeFailure({
    message: `the local setup bridge did not answer ${route} (${said(cause)})`,
    hint: 'Check that the terminal running mao setup --web is still open, then reload this page.',
  })

/** An answer this build cannot read: it was built against another version of the bridge, so the reload is the fix. */
const mismatch = (route: Route, cause: unknown) =>
  new SetupBridgeFailure({
    message: `the setup bridge answered ${route} with a shape this page does not expect (${said(cause)})`,
    hint: 'Reload the page; it was built against a different version of the bridge.',
  })

/** A status with no refusal body to read: the number is all this page knows. */
const answered = (route: Route, status: number) =>
  new SetupBridgeFailure({
    message: `the setup bridge answered ${route} ${status}`,
    hint: 'Reload this page; the terminal running mao setup --web shows the cause.',
  })

/**
 * One request to the bridge, with the CSRF token on every call after the exchange — reads included, because a read
 * reveals this installation's configuration, so it is not anonymous.
 */
const bridgeRequest = (
  options: Transport & { readonly route: Route; readonly method: 'GET' | 'POST' | 'DELETE'; readonly csrf: string | undefined; readonly body?: unknown },
) => {
  const built = HttpClientRequest.make(options.method)(new URL(options.route, options.base))
  const withToken = options.csrf === undefined ? built : HttpClientRequest.setHeader(built, 'x-maocode-csrf', options.csrf)
  return options.body === undefined ? withToken : HttpClientRequest.bodyJsonUnsafe(withToken, options.body)
}

/**
 * One call: the transport failure names the route and the restart, a refusal keeps the bridge's two lines, and a status
 * with no refusal of its own names the status. The answer is returned undecoded; `read` is what types it.
 */
const call = (
  options: Transport & { readonly route: Route; readonly method: 'GET' | 'POST' | 'DELETE'; readonly csrf: string | undefined; readonly body?: unknown },
): Effect.Effect<HttpClientResponse.HttpClientResponse, SetupBridgeFailure, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const response = yield* HttpClient.execute(bridgeRequest(options)).pipe(Effect.mapError(cause => offline(options.route, cause)))
    if (response.status < 400) return response
    const refusal = yield* HttpClientResponse.schemaBodyJson(Refusal)(response).pipe(Effect.option)
    return yield* Effect.fail(
      Option.isSome(refusal) ? new SetupBridgeFailure({ message: refusal.value.error, hint: refusal.value.hint }) : answered(options.route, response.status),
    )
  })

/** The answer decoded by the schema of the route it came from: a body this build does not know is a typed failure. */
const read = <S extends Schema.Constraint>(
  route: Route,
  schema: S,
  response: HttpClientResponse.HttpClientResponse,
): Effect.Effect<S['Type'], SetupBridgeFailure, S['DecodingServices']> =>
  HttpClientResponse.schemaBodyJson(schema)(response).pipe(Effect.mapError(cause => mismatch(route, cause)))

/** Trade the URL fragment's one-use bootstrap token for a session: the only call a fresh page makes without a CSRF. */
const exchangeSession = (options: Transport & { readonly bootstrap: string }) =>
  Effect.flatMap(call({ base: options.base, route: 'session', method: 'POST', csrf: undefined, body: { bootstrap: options.bootstrap } }), response =>
    read('session', Session, response),
  )

/** The routes, as the shared components' injected operations. */
const bridgeClient = (options: Transport & { readonly csrf: string }): SetupOperations => ({
  state: () =>
    Effect.flatMap(call({ base: options.base, route: 'state', method: 'GET', csrf: options.csrf }), response => read('state', SetupSnapshot, response)),
  review: review =>
    Effect.flatMap(call({ base: options.base, route: 'review', method: 'POST', csrf: options.csrf, body: review }), response =>
      read('review', SetupPreview, response),
    ),
  apply: planId =>
    Effect.flatMap(call({ base: options.base, route: 'apply', method: 'POST', csrf: options.csrf, body: { planId } }), response =>
      read('apply', SetupApplied, response),
    ),
  saveSecret: secret =>
    Effect.flatMap(call({ base: options.base, route: 'secrets', method: 'POST', csrf: options.csrf, body: secret }), response =>
      read('secrets', StoredSecret, response),
    ),
  finish: () => Effect.asVoid(call({ base: options.base, route: 'session', method: 'DELETE', csrf: options.csrf })),
})

/**
 * What the page shows for a call that failed: the route's own two lines, or — for a defect, which has no advice in it —
 * the one step that repairs a page nobody understands. `Cause.squash` is not this: it hands the page an Error whose
 * `hint` is `undefined`, and the reader gets a notice with nothing to do.
 */
const failureOf = (cause: Cause.Cause<SetupBridgeFailure>): SetupFailure =>
  Option.getOrElse(
    Cause.findErrorOption(cause),
    () =>
      new SetupBridgeFailure({
        message: 'the setup page stopped on an error no route reported',
        hint: 'Reload the page; the terminal running mao setup --web shows the cause.',
      }),
  )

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
const loginsClient = (options: Transport & { readonly csrf: string }) => ({
  read: () =>
    Effect.flatMap(call({ base: options.base, route: 'accounts', method: 'GET', csrf: options.csrf }), response => read('accounts', SetupLogins, response)),
  adopt: (id: string) =>
    Effect.flatMap(call({ base: options.base, route: 'accounts/adopt', method: 'POST', csrf: options.csrf, body: { id } }), response =>
      read('accounts/adopt', SetupAdopted, response),
    ),
})

/** The local bridge as one namespace: the session exchange, the routes, and the one line a stored key becomes. */
export class SetupBridge {
  static readonly exchange = exchangeSession
  static readonly client = bridgeClient
  static readonly logins = loginsClient
  static readonly failureOf = failureOf
  static readonly storedLine = storedLine
}
