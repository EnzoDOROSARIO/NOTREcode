import type { KernelShape } from '@notrecode/kernel/kernel-service'
import type { HttpMount, MountedRoute } from '@notrecode/transport/http-mount'
import { Effect, Option, Schema } from 'effect'
import { HttpServerRequest, HttpServerResponse } from 'effect/http'
import { shareLinksOpen } from './contracts.ts'
import { SharePage } from './page.ts'

/**
 * `GET /share/<token>` and its passphrase `POST`: the only page a viewer without a token-authenticated transport can
 * read. The route is transport only (parse the path, cookie and form, render the status); the logic is `shareLinks.open`,
 * invoked as a service. Mounts bypass the server token table, so the share token is the credential.
 */

const passphraseForm = Schema.Struct({ passphrase: Schema.String })

/** Everything a share page may do is inline CSS, a form to itself and nothing else. */
const securityHeaders = {
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
  'x-robots-tag': 'noindex, nofollow, noarchive, nosnippet',
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
}

/** `HttpServerResponse.html` drops options, so the status and headers go through `text` with the content type. */
const page = (html: string, status: number, extra: Readonly<Record<string, string>> = {}) =>
  HttpServerResponse.text(html, { status, headers: { ...securityHeaders, 'content-type': 'text/html; charset=utf-8', ...extra } })

const methodNotAllowed = () => HttpServerResponse.text('share links are GET pages', { status: 405, headers: securityHeaders })

/** `notre_share` is bound to the one link's path, so another link on the same host never sees it. */
const grantCookie = (options: { readonly path: string; readonly grant: string; readonly maxAgeSeconds: number; readonly secure: boolean }) =>
  `notre_share=${options.grant}; HttpOnly; SameSite=Strict; Path=${options.path}; Max-Age=${String(options.maxAgeSeconds)}${options.secure ? '; Secure' : ''}`

const shareLinksRoute = (options: { readonly kernel: KernelShape; readonly prefix: string }): MountedRoute => ({
  prefix: options.prefix,
  app: Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    if (request.method !== 'GET' && request.method !== 'POST') return methodNotAllowed()
    const [pathname = '', query = ''] = request.url.split('?')
    const token = pathname.slice(options.prefix.length)
    if (token === '') return page(SharePage.notFoundPage(), 404)
    const passphrase =
      request.method === 'POST'
        ? yield* HttpServerRequest.schemaBodyUrlParams(passphraseForm).pipe(
            Effect.map(body => body.passphrase),
            Effect.orElseSucceed(() => ''),
          )
        : ''
    const grant = request.cookies['notre_share']
    const client = Option.getOrElse(request.remoteAddress, () => 'unknown')
    const refresh = new URLSearchParams(query).get('refresh') === '1'
    const input: Schema.Schema.Type<typeof shareLinksOpen.input> =
      request.method === 'POST'
        ? grant === undefined
          ? { token, client, passphrase, refresh }
          : { token, client, passphrase, grant, refresh }
        : grant === undefined
          ? { token, client, refresh }
          : { token, client, grant, refresh }
    return yield* options.kernel.invoke(shareLinksOpen, input).pipe(
      Effect.map(result => {
        const path = `${options.prefix}${token}`
        if (result.status === 303 && result.grant !== null)
          return HttpServerResponse.empty({
            status: 303,
            headers: {
              ...securityHeaders,
              location: path,
              'set-cookie': grantCookie({ path, grant: result.grant, maxAgeSeconds: result.grantMaxAgeSeconds, secure: request.protocol === 'https' }),
            },
          })
        const headers = result.status === 429 ? { ...securityHeaders, 'retry-after': String(result.retryAfterSeconds ?? 60) } : securityHeaders
        return page(result.html, result.status, headers)
      }),
      // The plugin is not loaded (or its generation is gone): an unshared installation looks exactly like a dead link.
      Effect.catch(() => Effect.succeed(page(SharePage.notFoundPage(), 404))),
      Effect.withSpan('share-link serve'),
    )
  }),
})

/** Mounted whatever the entry says: with the plugin off, every link reads as dead rather than as a missing route. */
export const httpMount: HttpMount = context => Effect.succeed(shareLinksRoute({ kernel: context.kernel, prefix: context.prefix }))
