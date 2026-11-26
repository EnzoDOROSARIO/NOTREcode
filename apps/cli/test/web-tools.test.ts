import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Layer, Path, type Schema, type Scope } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { recordOutput, runCliIn, runMainIn, scratch } from './harness.ts'

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

const page = `<!doctype html><html><head><title>Release notes</title></head><body>
<nav>Home · Docs</nav>
<main><h1>maocode 0.1</h1><p>Adds <strong>web.fetch</strong> and <a href="/search">web.search</a>.</p><ul><li>SSRF guard</li><li>ETag cache</li></ul></main>
<footer>footer</footer></body></html>`

/** A local site and a SearXNG-shaped search endpoint: the CLI reaches both over real HTTP. */
const fixture = Effect.gen(function* () {
  const context = yield* Layer.build(NodeHttpServer.layerTest)
  return yield* Effect.gen(function* () {
    yield* HttpServer.serveEffect(
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        const url = new URL(request.url, 'http://fixture')
        if (url.pathname === '/notes') return HttpServerResponse.text(page, { contentType: 'text/html; charset=utf-8', headers: { etag: '"n1"' } })
        if (url.pathname === '/searx/search')
          return HttpServerResponse.text(
            JSON.stringify({
              results: [
                {
                  title: 'The Rust Book: ownership',
                  url: 'https://doc.rust-lang.org/book/ch04-00-understanding-ownership.html',
                  content: 'Ownership is a set of rules…',
                },
                { title: 'Rust by Example', url: 'https://doc.rust-lang.org/rust-by-example/scope/move.html', content: '' },
              ],
            }),
            { contentType: 'application/json' },
          )
        return HttpServerResponse.text('not found', { status: 404 })
      }),
    )
    return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
  }).pipe(Effect.provideContext(context))
})

const withConfig = (config: Schema.Json) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const dirs = yield* scratch
    yield* fs.writeFileString(path.join(dirs.home, 'config.json'), JSON.stringify({ plugins: { builtin: { 'web-tools': { config } } } }))
    return dirs
  })

describe.concurrent('mao web', () => {
  live(
    'fetch prints readable markdown with the untrusted marker; search and providers render; refusals and missing providers give a hint',
    () =>
      Effect.gen(function* () {
        const base = yield* fixture
        const dirs = yield* withConfig({ fetch: { allowHosts: ['127.0.0.1'] }, search: { providers: [{ id: 'searxng', url: `${base}/searx` }] } })
        const run = (args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })

        const fetched = yield* run(['web', 'fetch', `${base}/notes`])
        assert.isTrue(fetched.success, fetched.output)
        assert.strictEqual(fetched.stdout.trim(), `# maocode 0.1\n\nAdds **web.fetch** and [web.search](${base}/search).\n\n- SSRF guard\n- ETag cache`)
        assert.include(fetched.stderr, 'untrusted web content')
        assert.include(fetched.stderr, 'title: Release notes')
        yield* recordOutput({
          name: 'web-fetch',
          command: 'mao web fetch http://127.0.0.1:<port>/notes',
          text: fetched.output,
          replace: [[base, 'http://127.0.0.1:<port>']],
        })

        const json = yield* run(['web', 'fetch', `${base}/notes`, '--format', 'text', '--json'])
        assert.isTrue(json.success, json.output)
        const parsed: { readonly untrusted: boolean; readonly cache: string; readonly content: string } = JSON.parse(json.stdout)
        assert.strictEqual(parsed.untrusted, true)
        assert.include(parsed.content, 'Adds web.fetch and web.search.')

        const searched = yield* run(['web', 'search', 'rust ownership', '--limit', '2'])
        assert.isTrue(searched.success, searched.output)
        assert.include(
          searched.stdout,
          '1. The Rust Book: ownership\n   https://doc.rust-lang.org/book/ch04-00-understanding-ownership.html\n   Ownership is a set of rules…',
        )
        assert.include(searched.stderr, 'searxng: 2 result(s) for "rust ownership"')
        yield* recordOutput({
          name: 'web-search',
          command: 'mao web search "rust ownership" --limit 2',
          text: searched.output,
          replace: [[base, 'http://127.0.0.1:<port>']],
        })

        const providers = yield* run(['web', 'providers'])
        assert.isTrue(providers.success, providers.output)
        assert.match(providers.stdout, /^searxng\s+SearXNG\s+yes/mu)
        assert.match(providers.stdout, /^brave\s+Brave Search\s+no\s+\{"id":"brave","apiKey":"secret:BRAVE"\}/mu)
        yield* recordOutput({ name: 'web-providers', command: 'mao web providers', text: providers.output, replace: [[base, 'http://127.0.0.1:<port>']] })

        const guarded = yield* withConfig({})
        const blocked = yield* runMainIn({ home: guarded.home, project: guarded.project, args: ['web', 'fetch', `${base}/notes`] })
        assert.strictEqual(blocked.exitCode, 1)
        assert.include(blocked.stderr, 'is a loopback address')
        assert.include(blocked.stderr, 'allowHosts')
        yield* recordOutput({
          name: 'web-fetch-blocked',
          command: 'mao web fetch http://127.0.0.1:<port>/notes',
          text: blocked.output,
          replace: [[base, 'http://127.0.0.1:<port>']],
        })

        const unconfigured = yield* runMainIn({ home: guarded.home, project: guarded.project, args: ['web', 'search', 'rust'] })
        assert.strictEqual(unconfigured.exitCode, 1)
        assert.include(unconfigured.stderr, 'no web search provider is configured')
        assert.include(unconfigured.stderr, 'secret:BRAVE')
        yield* recordOutput({ name: 'web-search-unconfigured', command: 'mao web search rust', text: unconfigured.output, replace: [] })
      }),
    // Six commands, each booting the CLI runtime in-process (and the first one building the generated command table).
    10_000,
  )
})
