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
import { loadSetupAssets } from './setup-bridge-assets.ts'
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

const json = (status: number, body: unknown) =>
  answer(HttpServerResponse.text(JSON.stringify(body), { status, contentType: 'application/json; charset=utf-8' }))

const refused = (status: number, error: string, hint: string) => json(status, { error, hint })

const withCookie = (response: HttpServerResponse.HttpServerResponse, cookie: string) => HttpServerResponse.setHeader(response, 'set-cookie', cookie)

const routeOf = (url: string) => (url.split('?')[0] ?? '').replace('/api/setup/', '')

const setupApi = (options: {
  readonly kernel: KernelShape
  readonly bridge: SetupBridge
  readonly plans: Map<string, Plan>
  readonly finish: Deferred.Deferred<void>
}) => {
  const call = (operation: string, input: unknown) => options.kernel.invokeEncoded(operation, input).pipe(Effect.mapError(cliErrors.renderError))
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
    return Effect.succeed(refused(404, `no ${request.method} /api/setup/${route}`, 'The page exchanges the fragment, reads state, reviews and applies.'))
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
        if (page === 'builder' && !built)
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
        yield* out.line(`setup: ${url}`)
        if (yield* openBrowser(address)) yield* out.status('opened it in your browser (MAOCODE_OPEN=0 skips that); Ctrl+C stops the server')
        else yield* out.status('open the URL above in a browser; Ctrl+C stops the server')
        const remaining = Math.max(0, bridge.expiresAt - Date.now())
        yield* Effect.raceFirst(Deferred.await(finish), Effect.sleep(Duration.millis(remaining)))
        if (Option.isNone(yield* Deferred.poll(finish))) {
          bridge.revoke()
          yield* out.status('setup expired and the server stopped; run `mao setup --web` again for a fresh link')
        } else yield* out.status('setup finished; the server stopped')
      }),
    ),
  )
