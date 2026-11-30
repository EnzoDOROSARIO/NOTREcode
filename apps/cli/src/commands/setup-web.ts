/* oxlint-disable antislop/no-export-bag -- CLI entry points and the source-selection seam are independent boundaries. */
import type { KernelShape } from '@maocode/kernel'
import { SecretAlias, SecretProvider } from '@maocode/runtime-contracts/secret-backends'
import { makeNodeHttpServer } from '@maocode/transport'
import { Host } from '@maocode/host'
import { Config, Deferred, Duration, Effect, FileSystem, Option, Path, Schema, Stdio } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { cliErrors } from '../errors.ts'
import { Output } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'
import { servedContentType, servedFile } from '../served-assets.ts'
import { loadSetupAssets, type SetupAssetFiles } from './setup-bridge-assets.ts'
import { makeSetupBridge, type SetupBridge, type SetupRefusal } from './setup-bridge.ts'

/**
 * `mao setup --web`: the local setup app (`apps/setup/dist`, embedded in a release binary) served on 127.0.0.1, with the
 * docs profile builder (`docs/site/dist/builder/`) as the fallback while a checkout has no setup app. `--page` picks one
 * of the two explicitly, and the choice is a refusal with a build command when the page it names is not built; only the
 * default is lenient. Only this server answers `/api/setup/*`, through the kernel (`config.import`, `profiles.import`,
 * `profiles.use`), so the page changes exactly what the CLI and agents would.
 *
 * The URL it prints carries its one-use bootstrap token in the fragment, which the browser never sends in a request: the
 * page trades it for an `HttpOnly; SameSite=Strict` session cookie plus a CSRF token (`./setup-bridge.ts`), and the
 * server refuses every call without both, from another Host or Origin, or once the session expired.
 */

const SetupTarget = Schema.Literals(['installation', 'profile'])

export const SetupReview = Schema.Struct({
  target: SetupTarget,
  /** A `maocode.config` export (installation) or a `maocode.profile` file (profile), as the builder made it. */
  document: Schema.Json,
  /** For a profile: also make it this installation's default (`profiles.use`). */
  use: Schema.optionalKey(Schema.Boolean),
})
export type SetupReview = typeof SetupReview.Type

/** What the page sends for a key the person pasted: the value travels once, from the input to the local bridge. */
const SetupSecret = Schema.Struct({
  value: Schema.NonEmptyString.check(Schema.isMaxLength(4096)).annotate({ description: 'The credential, pasted into the setup page. Never returned.' }),
  alias: Schema.optionalKey(SecretAlias),
  for: Schema.optionalKey(SecretProvider),
  replace: Schema.optionalKey(Schema.Literal(true)),
})

/** What `secrets.set` answers, and all the setup page ever learns about a stored key: no value, no file path. */
const StoredSecret = Schema.Struct({ alias: Schema.String, reference: Schema.String, store: Schema.String })

export const SetupApply = Schema.Struct({ planId: Schema.String })
const SetupExchange = Schema.Struct({ bootstrap: Schema.NonEmptyString })
const ProfileName = Schema.Struct({ name: Schema.String })

/**
 * What the page learns about one official CLI login on this machine: which CLI it is, whether an account can use it, the
 * account that already does, and the hint saying which command comes next. The directory the login lives in is a
 * credential path and never crosses the bridge, so it is redacted out of the hint and out of every row.
 */
const SetupLogin = Schema.Struct({
  kind: Schema.String,
  adoptable: Schema.Boolean,
  account: Schema.NullOr(Schema.String),
  hint: Schema.String,
})
/** The account an adopted login became, as far as the page needs it: what it is called and what it runs. */
const SetupAccount = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  displayName: Schema.String,
  enabled: Schema.Boolean,
  /** The last `accounts.status` reading, or null before the first one. */
  auth: Schema.NullOr(Schema.String),
})
/** `GET accounts`: what `accounts.detect` and `accounts.list` say, minus every path and every secret reference. */
const SetupAccounts = Schema.Struct({
  logins: Schema.Array(SetupLogin),
  /** Detected logins no account uses yet: the count the step appears from. */
  pending: Schema.Int,
  settled: Schema.Boolean,
  accounts: Schema.Array(SetupAccount),
})
/** `POST accounts/adopt`: the id of one detected login, which is the CLI's kind (`claude`, `codex`, …). */
const SetupAdopt = Schema.Struct({ id: Schema.NonEmptyString.check(Schema.isMaxLength(40)) })
/** What adopting answered: the account ids created, and why a login was passed over. */
const SetupAdopted = Schema.Struct({ adopted: Schema.Array(Schema.String), skipped: Schema.Array(Schema.String) })

/** A detected login, as `accounts.detect` answers it: this is read by the bridge only, so it may carry the paths. */
const DetectionAnswer = Schema.Struct({
  logins: Schema.Array(
    Schema.Struct({ kind: Schema.String, profileDir: Schema.String, adoptable: Schema.Boolean, account: Schema.NullOr(Schema.String), hint: Schema.String }),
  ),
  pending: Schema.Int,
  settled: Schema.Boolean,
})
/** One `accounts.list` row: the account it names, with the fields the setup page shows and no path. */
const AccountsAnswer = Schema.Array(
  Schema.Struct({
    account: Schema.Struct({ id: Schema.String, kind: Schema.String, displayName: Schema.String, enabled: Schema.Boolean }),
    auth: Schema.NullOr(Schema.Struct({ state: Schema.String })),
  }),
)
/** What `accounts.adopt` answers: the accounts it created, and the logins it passed over with its reason. */
const AdoptAnswer = Schema.Struct({
  adopted: Schema.Array(Schema.Struct({ id: Schema.String })),
  skipped: Schema.Array(Schema.Struct({ profileDir: Schema.String, reason: Schema.String })),
})

/**
 * A path in a hint, replaced: `/home/me/.claude`, `C:\\Users\\me\\.claude`. A detected login's hint names where its
 * profile lives so the CLI's own docs make sense, and that directory is exactly what must not reach a page.
 */
const withoutPaths = (text: string) => text.replace(/(?:\/[A-Za-z0-9_.@+-]+){2,}|[A-Za-z]:\\(?:[^\\\s]+\\)*[^\\\s]+/gu, '<profile dir>')

interface Plan {
  readonly review: SetupReview
  /** The preview as JSON when it was reviewed: applying refuses when a fresh preview differs (the config drifted). */
  readonly preview: string
}

/** Every answer carries the same origin policy: no remote or inline script, no form posting elsewhere, no referrer. */
const setupHeaders = {
  'cache-control': 'no-store',
  'content-security-policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
}

const answer = (response: HttpServerResponse.HttpServerResponse) => HttpServerResponse.setHeaders(response, setupHeaders)

const json = <A>(status: number, body: A) => answer(HttpServerResponse.text(JSON.stringify(body), { status, contentType: 'application/json; charset=utf-8' }))

const refused = (status: number, error: string, hint: string) => json(status, { error, hint })

const withCookie = (response: HttpServerResponse.HttpServerResponse, cookie: string) => HttpServerResponse.setHeader(response, 'set-cookie', cookie)

const routeOf = (url: string) => (url.split('?')[0] ?? '').replace('/api/setup/', '')

const setupApi = (options: {
  readonly kernel: KernelShape
  readonly bridge: SetupBridge
  readonly plans: Map<string, Plan>
  readonly finish: Deferred.Deferred<void>
}) => {
  const call = (operation: string, input: Schema.Json) => options.kernel.invokeEncoded(operation, input).pipe(Effect.mapError(cliErrors.renderError))
  const preview = (review: SetupReview) =>
    review.target === 'installation'
      ? call('config.import', { document: review.document, mode: 'merge' })
      : call('profiles.import', { document: review.document, place: 'home' })
  const refusal = (blocked: SetupRefusal) => refused(blocked.status, blocked.error, blocked.hint)
  return (request: HttpServerRequest.HttpServerRequest) => {
    const route = routeOf(request.url)
    if (request.method === 'POST' && route === 'session')
      return Effect.gen(function* () {
        const input = yield* Effect.flatMap(request.json, Schema.decodeUnknownEffect(SetupExchange))
        const exchanged = options.bridge.exchange({ bootstrap: input.bootstrap })
        if (!exchanged.ok) return refusal(exchanged.refusal)
        return withCookie(json(200, { csrf: exchanged.session.csrf, expiresAt: exchanged.session.expiresAt }), options.bridge.cookieHeader(exchanged.session))
      })
    if (request.method === 'DELETE' && route === 'session')
      return Effect.gen(function* () {
        options.bridge.revoke()
        yield* Deferred.succeed(options.finish, undefined)
        return withCookie(json(200, { finished: true }), options.bridge.cookieHeader(undefined))
      })
    if (request.method === 'GET' && route === 'state')
      return Effect.gen(function* () {
        const diff = yield* call('config.diff', {})
        const profiles = yield* Effect.option(call('profiles.list', {}))
        return json(200, { diff, profiles: Option.getOrNull(profiles) })
      })
    if (request.method === 'POST' && route === 'review')
      return Effect.gen(function* () {
        const review = yield* Effect.flatMap(request.json, Schema.decodeUnknownEffect(SetupReview))
        const shown = yield* preview(review)
        const planId = crypto.randomUUID()
        options.plans.set(planId, { review, preview: JSON.stringify(shown) })
        return json(200, { planId, preview: shown })
      })
    if (request.method === 'POST' && route === 'apply')
      return Effect.gen(function* () {
        const input = yield* Effect.flatMap(request.json, Schema.decodeUnknownEffect(SetupApply))
        const plan = options.plans.get(input.planId)
        if (plan === undefined) return refused(404, 'this review is unknown or was already applied', 'Review the changes again, then apply.')
        const fresh = yield* preview(plan.review)
        if (JSON.stringify(fresh) !== plan.preview) {
          options.plans.delete(input.planId)
          return json(409, {
            error: 'the configuration changed since you reviewed it',
            hint: 'Nothing was written. Review again to see the current differences, then apply.',
            preview: fresh,
          })
        }
        options.plans.delete(input.planId)
        const applied =
          plan.review.target === 'installation'
            ? yield* call('config.import', { document: plan.review.document, mode: 'merge', apply: true, confirm: true })
            : yield* call('profiles.import', { document: plan.review.document, place: 'home', apply: true, confirm: true })
        const name = Schema.decodeUnknownOption(ProfileName)(plan.review.document)
        const used =
          plan.review.target === 'profile' && plan.review.use === true && Option.isSome(name) ? yield* call('profiles.use', { name: name.value.name }) : null
        return json(200, { applied, used })
      })
    if (request.method === 'GET' && route === 'accounts')
      return Effect.gen(function* () {
        const [detection, listed] = yield* Effect.all([
          Effect.flatMap(call('accounts.detect', {}), Schema.decodeUnknownEffect(DetectionAnswer)),
          Effect.flatMap(call('accounts.list', {}), Schema.decodeUnknownEffect(AccountsAnswer)),
        ])
        const answer: typeof SetupAccounts.Type = {
          logins: detection.logins.map(login => ({
            kind: login.kind,
            adoptable: login.adoptable,
            account: login.account,
            hint: withoutPaths(login.hint),
          })),
          pending: detection.pending,
          settled: detection.settled,
          accounts: listed.map(row => ({
            id: row.account.id,
            kind: row.account.kind,
            displayName: row.account.displayName,
            enabled: row.account.enabled,
            auth: row.auth === null ? null : row.auth.state,
          })),
        }
        return json(200, yield* Schema.encodeUnknownEffect(SetupAccounts)(answer))
      })
    if (request.method === 'POST' && route === 'accounts/adopt')
      return Effect.gen(function* () {
        const input = yield* Effect.flatMap(request.json, Schema.decodeUnknownEffect(SetupAdopt))
        const detection = yield* Effect.flatMap(call('accounts.detect', {}), Schema.decodeUnknownEffect(DetectionAnswer))
        const login = detection.logins.find(each => each.kind === input.id)
        // The row comes from a detection this page read: an id no detection named is a stale page, not a provider.
        if (login === undefined)
          return refused(
            404,
            `no ${input.id} login was detected on this machine`,
            'Reload the setup page to see the logins detected now, or sign in to that CLI and run `mao accounts detect`.',
          )
        if (!login.adoptable) return refused(422, withoutPaths(login.hint), 'Install the official CLI and sign in once, then reload this page.')
        if (login.account !== null) return refused(409, `${input.id} is already adopted as ${login.account}`, 'Nothing to do: reload the page and continue.')
        const adopted = yield* Effect.flatMap(call('accounts.adopt', { kinds: [input.id] }), Schema.decodeUnknownEffect(AdoptAnswer))
        const answer: typeof SetupAdopted.Type = {
          adopted: adopted.adopted.map(each => each.id),
          skipped: adopted.skipped.map(each => withoutPaths(each.reason)),
        }
        return json(200, yield* Schema.encodeUnknownEffect(SetupAdopted)(answer))
      }).pipe(
        // A malformed or oversized body is the page's mistake and gets a reload hint, never an internal error with a stack.
        Effect.catchTag('CliFailure', error => Effect.succeed(refused(422, error.message, error.hint))),
        Effect.catchCause(() =>
          Effect.as(
            Effect.logWarning('setup accounts adopt refused; the request body is not logged'),
            refused(400, 'the login was not adopted', 'Reload the setup page and click Adopt again.'),
          ),
        ),
      )

    if (request.method === 'POST' && route === 'secrets')
      return Effect.gen(function* () {
        const input = yield* Effect.flatMap(request.json, Schema.decodeUnknownEffect(SetupSecret))
        // Built field by field: an absent alias or provider is absent from the input, never undefined in it.
        const secret: Array<readonly [string, string | boolean]> = [['value', input.value]]
        if (input.alias !== undefined) secret.push(['alias', input.alias])
        if (input.for !== undefined) secret.push(['for', input.for])
        if (input.replace === true) secret.push(['replace', true])
        const stored = yield* Effect.flatMap(call('secrets.set', Object.fromEntries(secret)), Schema.decodeUnknownEffect(StoredSecret))
        // The answer names the reference a config value uses, the store and the alias: never the value, never its location.
        return json(200, stored)
      }).pipe(
        Effect.catchTag('CliFailure', error => Effect.succeed(refused(422, error.message, error.hint))),
        // A malformed body or a defect must not reach the request logger: the cause can quote what the person pasted.
        Effect.catchCause(() =>
          Effect.as(
            Effect.logWarning('setup secrets write refused; the request body is not logged'),
            refused(400, 'the key was not stored', 'Reload the setup page and paste the key again.'),
          ),
        ),
      )
    return Effect.succeed(
      refused(404, `no ${request.method} /api/setup/${route}`, 'The page exchanges the fragment, reads state, lists the CLI logins, reviews and applies.'),
    )
  }
}

/** The command that opens `url`: `BROWSER` when set (`none` skips it), else the platform opener by absolute path. */
const browserCommand = (options: { readonly url: string; readonly platform: string; readonly browser: string | undefined }) => {
  const url = options.url
  const browser = options.browser
  if (browser !== undefined && browser !== '') return browser === 'none' ? undefined : { command: browser, args: [url] }
  const platform = options.platform
  if (platform === 'darwin') return { command: '/usr/bin/open', args: [url] }
  if (platform === 'win32') return { command: 'C:\\Windows\\System32\\cmd.exe', args: ['/c', 'start', '', url] }
  return { command: '/usr/bin/xdg-open', args: [url] }
}

/** Same rule as `docs:serve` and the web dev server: open a tab from a terminal, never from a script; `MAOCODE_OPEN=0|1` decides. */
const openBrowser = Effect.fn('setup web browser open')(function* (url: string) {
  const wanted = Option.getOrUndefined(yield* Config.option(Config.String('MAOCODE_OPEN')))
  const ci = yield* Config.option(Config.String('CI'))
  const open = wanted === undefined ? (yield* (yield* Stdio.Stdio).stdoutIsTerminal) && Option.isNone(ci) : wanted !== '0' && wanted !== 'false'
  const browser = Option.getOrUndefined(yield* Config.option(Config.String('BROWSER')))
  const command = browserCommand({ url, platform: (yield* Host).platform, browser })
  if (!open || command === undefined) return false
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const code = yield* Effect.scoped(
    Effect.flatMap(
      spawner.spawn(ChildProcess.make(command.command, command.args, { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })),
      handle => handle.exitCode,
    ),
  ).pipe(Effect.option)
  return Option.isSome(code) && code.value === 0
})

/** The page `mao setup --web` serves: the setup app, or the docs profile builder. */
export type SetupPage = 'builder' | 'app'

/** Where one `mao setup --web` session stands: serving its one-use link, finished by the page, or past its lifetime. */
export type SetupLinkState =
  | { readonly _tag: 'Ready'; readonly url: string; readonly opened: boolean }
  | { readonly _tag: 'Done' }
  | { readonly _tag: 'Expired' }

const stateNames = { ready: 'ready', done: 'done', expired: 'expired' } as const

/** A state word in a fixed column, then what it says: two sessions line up, and a pipe greps the word, never a glyph. */
const stateLine = (state: keyof typeof stateNames, text: string) => `${stateNames[state].padEnd(8)} ${text}`

/**
 * The lines a terminal reads for one state of `mao setup --web`: the word that says where the walk stands, the link with
 * its host and port (rooted and pasteable, never a relative path), then the one action that comes next.
 */
export const setupLinkLines = (state: SetupLinkState): ReadonlyArray<string> =>
  state._tag === 'Ready'
    ? [
        stateLine('ready', `setup: ${state.url}`),
        state.opened
          ? 'next: finish the page in the browser that opened it (MAOCODE_OPEN=0 skips opening it); Ctrl+C stops the server'
          : 'next: open that link in a browser to finish setup; Ctrl+C stops the server',
      ]
    : state._tag === 'Expired'
      ? [stateLine('expired', 'setup link expired; the server stopped'), 'next: run `mao setup --web` again for a fresh link']
      : [stateLine('done', 'setup finished; the server stopped')]

export const builderSource = (options: { readonly app: SetupAssetFiles | undefined; readonly siteBuilt: boolean }): 'embedded' | 'site' | undefined =>
  options.app?.files.has('/builder/index.html') ? 'embedded' : options.siteBuilt ? 'site' : undefined

/** Serve the setup page with its API until it finishes, expires or is interrupted (Ctrl+C). */
export const setupWeb = (options: { readonly port: number; readonly page: SetupPage | undefined }) =>
  withCliRuntime(({ kernel }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const out = yield* Output
        const site = path.resolve(yield* path.fromFileUrl(new URL('../../../../docs/site/dist', import.meta.url)))
        const built = yield* fs.exists(path.join(site, 'builder', 'index.html'))
        const app = Option.getOrUndefined(
          yield* loadSetupAssets({
            directory: path.resolve(yield* path.fromFileUrl(new URL('../../../setup/dist', import.meta.url))),
          }).pipe(Effect.mapError(error => cliErrors.failure(error.message, error.hint))),
        )
        // The default stays the setup app when a checkout or a binary has one; naming a page is a promise this command keeps
        // or refuses, so a walk that asks for the builder never gets the setup app instead.
        const page: SetupPage = options.page ?? (app === undefined ? 'builder' : 'app')
        if (page === 'app' && app === undefined)
          return yield* cliErrors.failure(
            'the setup app is not built',
            'Run `node apps/setup/src/build.ts` in the maocode checkout, then `mao setup --web --page app` again; `--page builder` serves the docs profile builder instead.',
          )
        const builder = builderSource({ app, siteBuilt: built })
        if (page === 'builder' && builder === undefined)
          return yield* cliErrors.failure(
            'the docs profile builder is not built',
            'Run `node --run docs:build` in the maocode checkout, then `mao setup --web --page builder` again; without the flag, the setup app is served when apps/setup/dist exists.',
          )
        const plans = new Map<string, Plan>()
        const finish = yield* Deferred.make<void>()
        const server = yield* makeNodeHttpServer({ port: options.port, host: '127.0.0.1' })
        const address = HttpServer.formatAddress(server.address)
        const port = Number(new URL(address).port)
        const bridge = makeSetupBridge({ port, now: () => Date.now() })
        const api = setupApi({ kernel, bridge, plans, finish })
        yield* server.serve(
          Effect.gen(function* () {
            const request = yield* HttpServerRequest.HttpServerRequest
            const pathname = request.url.split('?')[0] ?? ''
            if (pathname.startsWith('/api/setup/')) {
              const blocked = bridge.guard({ method: request.method, url: request.url, headers: request.headers, now: Date.now() })
              if (blocked !== undefined) return refused(blocked.status, blocked.error, blocked.hint)
              return yield* api(request)
            }
            if (request.method !== 'GET') return refused(405, 'only GET', 'The setup page is static; its API lives under /api/setup/.')
            const file = servedFile(request.url)
            if (file === undefined) return refused(400, 'bad path', 'Open the URL mao setup --web printed.')
            if (page === 'app' && app !== undefined) {
              const bytes = app.files.get(file)
              if (bytes === undefined) return refused(404, `not found: ${file}`, 'Follow the links on the setup page.')
              return answer(HttpServerResponse.uint8Array(bytes, { contentType: servedContentType(file) }))
            }
            if (pathname === '/' || pathname === '') return answer(HttpServerResponse.redirect('/builder/', { status: 302 }))
            if (builder === 'embedded' && pathname.startsWith('/builder/')) {
              const bytes = app?.files.get(file)
              if (bytes === undefined) return refused(404, `not found: ${file}`, 'Follow the links on the setup page.')
              return answer(HttpServerResponse.uint8Array(bytes, { contentType: servedContentType(file) }))
            }
            const bytes = yield* Effect.option(fs.readFile(path.join(site, file.substring(1))))
            if (Option.isNone(bytes)) return refused(404, `not found: ${file}`, 'Follow the links on the setup page.')
            return answer(HttpServerResponse.uint8Array(bytes.value, { contentType: servedContentType(file) }))
          }).pipe(
            Effect.catchCause(cause =>
              Effect.as(
                Effect.logError('setup web request failed', cause),
                refused(500, 'internal error', 'Retry; the terminal running mao setup --web shows the cause.'),
              ),
            ),
          ),
        )
        const url = `${address}/#${bridge.bootstrap()}`
        // The link is the command's answer, so it goes to stdout; the action left goes beside it as a diagnostic.
        const serving = setupLinkLines({ _tag: 'Ready', url, opened: yield* openBrowser(address) })
        yield* out.line(serving[0] ?? '')
        for (const line of serving.slice(1)) yield* out.status(line)
        const remaining = Math.max(0, bridge.expiresAt - Date.now())
        yield* Effect.raceFirst(Deferred.await(finish), Effect.sleep(Duration.millis(remaining)))
        if (Option.isNone(yield* Deferred.poll(finish))) {
          bridge.revoke()
          for (const line of setupLinkLines({ _tag: 'Expired' })) yield* out.status(line)
        } else for (const line of setupLinkLines({ _tag: 'Done' })) yield* out.status(line)
      }),
    ),
  )
