import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Effect, Layer, Ref } from 'effect'
import { FetchHttpClient, HttpServer, HttpServerResponse } from 'effect/http'
import { watchtowerReport, watchtowerScan } from '../src/contracts.ts'
import { watchtowerPlugin } from '../src/index.ts'
import { database } from './harness.ts'

/** A GitHub releases Atom feed, the shape `https://github.com/<owner>/<repo>/releases.atom` serves. */
const atom = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="en-US">
  <id>tag:github.com,2008:/pingdotgg/t3code/releases</id>
  <title>Release notes from t3code</title>
  <entry>
    <id>tag:github.com,2008:Repository/1/v1.2.0</id>
    <link rel="alternate" type="text/html" href="https://github.com/pingdotgg/t3code/releases/tag/v1.2.0"/>
    <title>v1.2.0 — MCP &amp; skills</title>
    <content type="html">&lt;ul&gt;&lt;li&gt;&lt;strong&gt;MCP gateway.&lt;/strong&gt; Every agent gets the app&amp;#39;s MCP servers.&lt;/li&gt;&lt;li&gt;Import skills from Claude Code by &lt;a href=&quot;https://github.com/a&quot;&gt;@a&lt;/a&gt; in #12&lt;/li&gt;&lt;/ul&gt;</content>
  </entry>
  <entry>
    <id>tag:github.com,2008:Repository/1/v1.1.0</id>
    <link rel="alternate" type="text/html" href="https://github.com/pingdotgg/t3code/releases/tag/v1.1.0"/>
    <title>v1.1.0: faster scans</title>
  </entry>
</feed>`

it.live('reads a release feed into the scan and the report, keeps it offline and on HTTP error, and warns off a non-feed', () =>
  Effect.scoped(
    Effect.gen(function* () {
      const page = yield* Ref.make(HttpServerResponse.text(atom))
      const server = yield* Layer.build(NodeHttpServer.layerTest)
      const url = yield* Effect.gen(function* () {
        yield* HttpServer.serveEffect(Ref.get(page))
        return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
      }).pipe(Effect.provideContext(server))
      const kernel = yield* makeKernel([watchtowerPlugin({ sources: [{ id: 'rel', name: 'Rel', feeds: [url] }] })])

      const first = yield* kernel.invoke(watchtowerScan, {})
      // The newest release's notes are the changelog section, under its title; every title and item is a signal.
      assert.deepStrictEqual(first.sources[0]?.changelog, [
        'v1.2.0 — MCP & skills',
        "MCP gateway. Every agent gets the app's MCP servers.",
        'Import skills from Claude Code',
      ])
      assert.strictEqual(first.sources[0]?.signalCount, 4)
      assert.deepStrictEqual(first.sources[0]?.warnings, [])
      const report = yield* kernel.invoke(watchtowerReport, {})
      assert.match(report.markdown, /Changelog v1\.2\.0 — MCP & skills:\n- MCP gateway\./)

      const offline = yield* kernel.invoke(watchtowerScan, { offline: true })
      assert.strictEqual(offline.sources[0]?.signalCount, 4)

      yield* Ref.set(page, HttpServerResponse.text('unavailable', { status: 503 }))
      const unavailable = yield* kernel.invoke(watchtowerScan, {})
      assert.strictEqual(unavailable.sources[0]?.signalCount, 4)
      assert.match(unavailable.sources[0]?.warnings[0] ?? '', /HTTP 503/)

      yield* Ref.set(page, HttpServerResponse.text('<html><body><h1>Releases</h1></body></html>'))
      const notAFeed = yield* kernel.invoke(watchtowerScan, {})
      assert.strictEqual(notAFeed.sources[0]?.signalCount, 4)
      assert.match(notAFeed.sources[0]?.warnings.join('\n') ?? '', /not an Atom or RSS feed/)
    }).pipe(Effect.provide(database), Effect.provide(FetchHttpClient.layer), Effect.provide(NodeServices.layer)),
  ),
)
