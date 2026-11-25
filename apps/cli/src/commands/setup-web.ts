import type { KernelShape } from '@maocode/kernel'
import { makeNodeHttpServer } from '@maocode/transport'
import { Host } from '@maocode/host'
import { Config, Effect, FileSystem, Option, Path, Schema, Stdio } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { cliErrors } from '../errors.ts'
import { Output } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'

/**
 * `mao setup --web`: the docs site's profile builder (`docs/site/dist/builder/`), served on 127.0.0.1 with a one-time
 * token so the page can also preview and apply its result to this installation. The page is the same static page the
 * docs publish; only this server answers `/api/setup/*`, through the kernel (`config.import`, `profiles.import`,
 * `profiles.use`), so it changes exactly what the CLI and agents would.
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

export const SetupApply = Schema.Struct({ planId: Schema.String })

const ProfileName = Schema.Struct({ name: Schema.String })

interface Plan {
  readonly review: SetupReview
  /** The preview as JSON when it was reviewed: applying refuses when a fresh preview differs (the config drifted). */
  readonly preview: string
}

const json = (status: number, body: unknown) => HttpServerResponse.text(JSON.stringify(body), { status, contentType: 'application/json; charset=utf-8' })
const refused = (status: number, error: string, hint: string) => json(status, { error, hint })

const contentTypes = new Map([
  ['.css', 'text/css; charset=utf-8'],
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.png', 'image/png'],
  ['.svg', 'image/svg+xml'],
  ['.woff2', 'font/woff2'],
  ['.xml', 'application/xml; charset=utf-8'],
])
const contentTypeOf = (file: string) => contentTypes.get(file.slice(file.lastIndexOf('.'))) ?? 'application/octet-stream'

/** The site file a path asks for (`/catalog/goals/` → `catalog/goals/index.html`), or `undefined` when it leaves the site. */
const siteFile = (url: string) => {
  let decoded: string
  try {
    decoded = decodeURIComponent(url.split('?')[0] ?? '')
  } catch {
    return undefined
  }
  const segments = decoded.split('/').filter(segment => segment !== '' && segment !== '.')
  if (segments.includes('..')) return undefined
  const last = segments.at(-1) ?? ''
  return last.includes('.') ? segments.join('/') : [...segments, 'index.html'].join('/')
}

/** Equal-time comparison, so the token cannot be guessed byte by byte from response times. */
const sameToken = (left: string, right: string) => {
  if (left.length !== right.length) return false
  let difference = 0
  for (let index = 0; index < left.length; index += 1) difference |= left.charCodeAt(index) ^ right.charCodeAt(index)
  return difference === 0
}

const randomHex = (bytes: number) => [...crypto.getRandomValues(new Uint8Array(bytes))].map(byte => byte.toString(16).padStart(2, '0')).join('')

/**
 * Only this page may call the API: the Host is the loopback address the server bound (no DNS rebinding), a browser
 * request comes from the same origin (no other site posting to it), and every call carries the token printed once.
 * Returns why a request is refused, or `undefined` when it may proceed.
 */
export const setupRefusal = (options: {
  readonly method: string
  readonly headers: Readonly<Record<string, string | undefined>>
  readonly port: number
  readonly token: string
}): { readonly error: string; readonly hint: string } | undefined => {
  const host = options.headers['host'] ?? ''
  if (host !== `127.0.0.1:${options.port}` && host !== `localhost:${options.port}`)
    return { error: `refused Host ${host === '' ? '(none)' : host}`, hint: `Open the URL mao setup --web printed (http://127.0.0.1:${options.port}/…).` }
  const origin = options.headers['origin']
  if (origin !== undefined && origin !== `http://${host}`)
    return { error: `refused Origin ${origin}`, hint: 'Only the setup page this command serves may call it.' }
  if (options.method !== 'GET' && origin === undefined) return { error: 'refused a request without an Origin', hint: 'Use the setup page in a browser.' }
  if (!sameToken(options.headers['x-maocode-setup-token'] ?? '', options.token))
    return { error: 'missing or wrong setup token', hint: 'Open the exact URL mao setup --web printed; restart it for a new token.' }
  return undefined
}

const setupApi = (options: { readonly kernel: KernelShape; readonly port: number; readonly token: string; readonly plans: Map<string, Plan> }) => {
  const call = (operation: string, input: unknown) => options.kernel.invokeEncoded(operation, input).pipe(Effect.mapError(cliErrors.renderError))
  const preview = (review: SetupReview) =>
    review.target === 'installation'
      ? call('config.import', { document: review.document, mode: 'merge' })
      : call('profiles.import', { document: review.document, place: 'home' })
  return (request: HttpServerRequest.HttpServerRequest, route: string) =>
    Effect.gen(function* () {
      const blocked = setupRefusal({ method: request.method, headers: request.headers, port: options.port, token: options.token })
      if (blocked !== undefined) return refused(403, blocked.error, blocked.hint)
      if (request.method === 'GET' && route === 'state') {
        const diff = yield* call('config.diff', {})
        const profiles = yield* Effect.option(call('profiles.list', {}))
        return json(200, { diff, profiles: Option.getOrNull(profiles) })
      }
      if (request.method === 'POST' && route === 'review') {
        const review = yield* Effect.flatMap(request.json, Schema.decodeUnknownEffect(SetupReview))
        const shown = yield* preview(review)
        const planId = randomHex(12)
        options.plans.set(planId, { review, preview: JSON.stringify(shown) })
        return json(200, { planId, preview: shown })
      }
      if (request.method === 'POST' && route === 'apply') {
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
      }
      return refused(404, `no ${request.method} /api/setup/${route}`, 'The page calls GET state, POST review and POST apply.')
    }).pipe(
      Effect.catch(error =>
        Effect.succeed(
          cliErrors.isCliFailure(error)
            ? refused(422, error.message, error.hint)
            : refused(400, 'the request body is not what the setup page sends', 'Reload the setup page and try again.'),
        ),
      ),
    )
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

/** Serve the builder with its API until interrupted (Ctrl+C). */
export const setupWeb = (options: { readonly port: number }) =>
  withCliRuntime(({ kernel }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const out = yield* Output
        const site = path.resolve(yield* path.fromFileUrl(new URL('../../../../docs/site/dist', import.meta.url)))
        const built = yield* fs.exists(path.join(site, 'builder', 'index.html'))
        const token = randomHex(24)
        const plans = new Map<string, Plan>()
        const server = yield* makeNodeHttpServer({ port: options.port, host: '127.0.0.1' })
        const address = HttpServer.formatAddress(server.address)
        const port = Number(new URL(address).port)
        const api = setupApi({ kernel, port, token, plans })
        yield* server.serve(
          Effect.gen(function* () {
            const request = yield* HttpServerRequest.HttpServerRequest
            const pathname = request.url.split('?')[0] ?? ''
            if (pathname.startsWith('/api/setup/')) return yield* api(request, pathname.slice('/api/setup/'.length))
            if (request.method !== 'GET') return refused(405, 'only GET', 'The setup page is static; its API lives under /api/setup/.')
            if (pathname === '/' || pathname === '') return HttpServerResponse.redirect('/builder/', { status: 302 })
            if (!built) return refused(404, 'the docs site is not built', 'Run `pnpm run docs:build` in the maocode checkout, then `mao setup --web` again.')
            const file = siteFile(request.url)
            if (file === undefined) return refused(400, 'bad path', 'Open the URL mao setup --web printed.')
            const bytes = yield* Effect.option(fs.readFile(path.join(site, file)))
            if (Option.isNone(bytes)) return refused(404, `not found: /${file}`, 'Follow the links on the setup page.')
            return HttpServerResponse.uint8Array(bytes.value, { contentType: contentTypeOf(file) })
          }).pipe(
            Effect.catchCause(cause =>
              Effect.as(
                Effect.logError('setup web request failed', cause),
                refused(500, 'internal error', 'Retry; the terminal running mao setup --web shows the cause.'),
              ),
            ),
          ),
        )
        const url = `${address}/builder/?token=${token}`
        yield* out.line(`setup: ${url}`)
        if (!built) yield* out.status('the docs site is not built yet: run `pnpm run docs:build`, then reload the page')
        if (yield* openBrowser(url)) yield* out.status('opened it in your browser (MAOCODE_OPEN=0 skips that); Ctrl+C stops the server')
        else yield* out.status('open it in a browser; Ctrl+C stops the server')
        return yield* Effect.never
      }),
    ),
  )
