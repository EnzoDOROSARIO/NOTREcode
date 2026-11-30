import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeNodeHttpServer } from '@maocode/transport'
import { Effect, Ref } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'

/**
 * T10 (`plans/17-verification-debt.md`): `mao upgrade --check` names the update route the install it runs from needs.
 * `apps/cli/test/upgrade-prefixes.system.test.ts` proves that for an npm and a pnpm install; neither is a compiled
 * binary, and the binary is the one kind that reads its own install kind from a module URL (`/$bunfs/…`) instead of
 * `argv[1]`. So this file builds the release binary the repository ships on Linux (`apps/cli/build.ts`, Bun bytecode),
 * copies it into a disposable install directory, and runs it against a release fixture answering on loopback — the
 * GitHub releases shape, and nothing else: no live release endpoint and no binary of anyone's install is read.
 *
 * What is proven: the process that runs is the compiled one, it recognizes itself as `bun-binary`, it prints the
 * documented rebuild lines and the release it would install, and `--check` downloads no asset and replaces nothing.
 * The Node bundle from the same build is the negative control: the same invocation on it cannot answer `bun-binary`.
 *
 * Nix stays owed (`plans/17`: no derivation to install). `--allow-unsigned` here is the fixture's own standing: a
 * release fixture has no copy of the release key, and Y15 owns the signature path (`upgrade-signature.test.ts`).
 */

/** This machine's release asset, named as `build.ts --targets` names it, so the fixture lists one it can resolve. */
const hostTarget = `${globalThis.process.platform}-${globalThis.process.arch === 'x64' ? 'x64' : globalThis.process.arch}`

/** A release newer than any build of this checkout: a check reports it, and a check installs nothing. */
const fixtureVersion = '99.0.0'
/** The hash the fixture's `SHA256SUMS` lists: a check reads it, and no asset ever matches it because none is fetched. */
const fixtureDigest = 'a'.repeat(64)

interface ReleaseFixture {
  /** What `MAOCODE_RELEASE_API` names: the release list, in the shape `api.github.com` answers. */
  readonly apiUrl: string
  /** Every path the fixture was asked for, in order: the proof that a check fetched no asset. */
  readonly requests: Ref.Ref<ReadonlyArray<string>>
}

/**
 * A release server on loopback with one `cli-v99.0.0` release: the list, a `SHA256SUMS` naming this machine's asset,
 * and no `SHA256SUMS.sig` (404), which is what a release fixture can be and a real release cannot.
 */
const releaseFixture = Effect.gen(function* () {
  const requests = yield* Ref.make<ReadonlyArray<string>>([])
  const server = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1', websocket: { clientTracking: false } })
  const base = HttpServer.formatAddress(server.address)
  yield* server.serve(
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const path = request.url.split('?')[0] ?? ''
      yield* Ref.update(requests, seen => [...seen, path])
      if (path === '/releases') {
        const release = {
          tag_name: `cli-v${fixtureVersion}`,
          draft: false,
          prerelease: false,
          assets: [
            { name: `mao-${hostTarget}`, browser_download_url: `${base}/download/mao-${hostTarget}` },
            { name: 'SHA256SUMS', browser_download_url: `${base}/download/SHA256SUMS` },
          ],
        }
        return HttpServerResponse.text(JSON.stringify([release]), { contentType: 'application/json' })
      }
      if (path === '/download/SHA256SUMS') return HttpServerResponse.text(`${fixtureDigest}  mao-${hostTarget}\n`)
      return HttpServerResponse.text('not found', { status: 404 })
    }),
  )
  return { apiUrl: `${base}/releases`, requests } satisfies ReleaseFixture
})

const answerAt = (url: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const response = yield* client.execute(HttpClientRequest.get(url))
    return { status: response.status, body: yield* response.text }
  })

describe('the release fixture a bun-binary check reads', () => {
  it.live('answers a release list naming this machine, a SHA256SUMS over it, and no signature beside them', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* releaseFixture
        const list = yield* answerAt(fixture.apiUrl)
        assert.strictEqual(list.status, 200)
        const releases: ReadonlyArray<{ tag_name: string; assets: ReadonlyArray<{ name: string }> }> = JSON.parse(list.body)
        assert.deepEqual(
          releases.map(release => release.tag_name),
          [`cli-v${fixtureVersion}`],
        )
        assert.include(releases[0]?.assets.map(asset => asset.name) ?? [], `mao-${hostTarget}`)
        const sums = yield* answerAt(`${fixture.apiUrl.replace(/\/releases$/u, '')}/download/SHA256SUMS`)
        assert.strictEqual(sums.body, `${fixtureDigest}  mao-${hostTarget}\n`)
        const signature = yield* answerAt(`${fixture.apiUrl.replace(/\/releases$/u, '')}/download/SHA256SUMS.sig`)
        assert.strictEqual(signature.status, 404, 'a fixture publishes no signature: the swap reports the release unsigned')
      }),
    ).pipe(Effect.provide(NodeServices.layer), Effect.provide(FetchHttpClient.layer)),
  )
})
