import { artifactsOpen } from '@maocode/artifacts/contracts'
import { CurrentInvocation, type KernelShape } from '@maocode/kernel'
import { Effect } from 'effect'
import { HttpServerRequest, HttpServerResponse } from 'effect/http'
import type { MountedRoute } from './server.ts'

/** The token is the credential: whoever holds a fresh read handle may read that one artifact, nothing else. */
const handleInvocation = { participant: { id: 'artifact-handle', kind: 'service' as const }, scope: {}, correlationId: 'artifact-handle' }

const refusals: Readonly<Record<string, { readonly status: number; readonly error: string }>> = {
  ArtifactHandleInvalid: { status: 403, error: 'the read handle expired or is for another artifact; call artifacts.get for a fresh one' },
  ArtifactNotFound: { status: 404, error: 'no such artifact; it was removed or pruned (artifacts.list shows what is stored)' },
  ResolutionError: { status: 404, error: 'the artifacts plugin is not loaded; enable plugins.builtin.artifacts' },
}

/** Types a browser may render inline; anything else downloads, so a stored HTML or SVG file never runs on this origin. */
const inlineTypes: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf', 'text/plain'])

/**
 * `GET /artifacts/<id>?token=<token>`: the bytes a read handle from `artifacts.get` grants (an `<img src>` in the web
 * app, a link an agent hands over). Served beside the transport while the artifacts plugin is loaded; 404 otherwise.
 */
export const artifactsRoute = (options: { readonly kernel: KernelShape }): MountedRoute => ({
  prefix: '/artifacts/',
  app: Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    if (request.method !== 'GET') return HttpServerResponse.jsonUnsafe({ error: 'GET only' }, { status: 405 })
    const [pathname = '', query = ''] = request.url.split('?')
    const id = decodeURIComponent(pathname.slice('/artifacts/'.length))
    const token = new URLSearchParams(query).get('token') ?? ''
    if (id === '' || token === '') return HttpServerResponse.jsonUnsafe({ error: 'GET /artifacts/<id>?token=<token> from artifacts.get' }, { status: 400 })
    return yield* options.kernel.invoke(artifactsOpen, { id, token }).pipe(
      Effect.map(opened => {
        const inline = inlineTypes.has(opened.artifact.mediaType)
        return HttpServerResponse.uint8Array(opened.bytes, {
          contentType: inline ? opened.artifact.mediaType : 'application/octet-stream',
          headers: {
            // Content-addressed: the bytes behind an id never change.
            'cache-control': 'private, max-age=86400, immutable',
            'x-content-type-options': 'nosniff',
            'content-security-policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'",
            'content-disposition': `${inline ? 'inline' : 'attachment'}; filename="${(opened.artifact.name ?? 'artifact').replace(/["\\\r\n]/g, '_')}"`,
          },
        })
      }),
      Effect.catch(error => {
        const known = refusals[error._tag]
        const refusal = known ?? { status: 500, error: `could not read the artifact (${error._tag}); retry, or check the server log` }
        return Effect.succeed(HttpServerResponse.jsonUnsafe({ error: refusal.error }, { status: refusal.status }))
      }),
      Effect.provideService(CurrentInvocation, handleInvocation),
      Effect.withSpan('artifact serve'),
    )
  }),
})
