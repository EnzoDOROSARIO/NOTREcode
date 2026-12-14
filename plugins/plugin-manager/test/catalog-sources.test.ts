import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { makeNodeHttpServer } from '@notrecode/transport'
import { Effect, FileSystem, Path, Ref } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { pluginsCatalog, pluginsCatalogAddSource, pluginsCatalogRemoveSource, pluginsCatalogSources } from '../src/contracts.ts'
import { PluginIndex } from '../src/plugin-index.ts'
import { scratch, session } from './harness.ts'

// Each test boots a runtime: seconds, not milliseconds.
const boots = 30_000

const release = (id: string, name: string) => ({ id, name, description: `${name}.`, source: `npm:${id}@1.0.0`, version: '1.0.0' })

/** Two catalogs on one local port (`/a/…`, `/b/…`), each switchable down, counting the fetches it answered. */
const twoHosts = Effect.gen(function* () {
  const up = yield* Ref.make({ a: true, b: true })
  const hits = yield* Ref.make({ a: 0, b: 0 })
  /** Releases source A starts listing later, so a refresh can say what arrived. */
  const arrived = yield* Ref.make<ReadonlyArray<string>>([])
  const server = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1' })
  const extra = (ids: ReadonlyArray<string>) => ids.map(id => release(id, id))
  const bodies = {
    a: JSON.stringify({ version: 1, plugins: [release('linear-sync', 'Linear sync'), release('shared', 'Shared from A')] }),
    b: JSON.stringify({ version: 1, plugins: [release('shared', 'Shared from B'), release('jira-sync', 'Jira sync')] }),
  }
  yield* server.serve(
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const which = request.url.startsWith('/a/') ? 'a' : 'b'
      if (!(yield* Ref.get(up))[which]) return HttpServerResponse.text('down', { status: 503 })
      yield* Ref.update(hits, each => ({ ...each, [which]: each[which] + 1 }))
      const body = which === 'a' ? JSON.stringify({ version: 1, plugins: [...JSON.parse(bodies.a).plugins, ...extra(yield* Ref.get(arrived))] }) : bodies.b

      return HttpServerResponse.text(body, { contentType: 'application/json' })
    }),
  )
  const base = HttpServer.formatAddress(server.address)

  return { a: `${base}/a/notrecode.catalog.json`, b: `${base}/b/notrecode.catalog.json`, up, hits, arrived }
})

/**
 * Discover reads 1..N catalogs (plans/work/marketplace-plan.md D14): every source is fetched and cached on its own, the
 * entries merge with the first source winning an id clash, a source that is down is one status row, and the sources are
 * listed, added and removed through operations.
 */
describe('plugins.catalog with several sources', () => {
  it.live(
    'merges sources in order, reports shadowed ids, survives one source down, caches each source, adds and removes sources',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        const hosts = yield* twoHosts
        yield* fs.makeDirectory(dirs.home, { recursive: true })
        yield* fs.writeFileString(
          path.join(dirs.home, 'config.json'),
          JSON.stringify({
            plugins: { builtin: { 'plugin-manager': { config: { catalog: { sources: [{ url: hosts.a, name: 'team' }, { url: hosts.b }] } } } } },
          }),
        )
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel

            const both = yield* kernel.invoke(pluginsCatalog, {})
            assert.deepStrictEqual(
              both.sources.map(each => [each.name, each.state, each.releases, each.shadowed]),
              [
                ['team', 'fresh', 2, []],
                ['127.0.0.1', 'fresh', 2, ['shared']],
              ],
            )
            const byId = new Map(both.entries.map(entry => [entry.id, entry] as const))
            assert.deepInclude(byId.get('shared'), { name: 'Shared from A', listedBy: 'team' })
            assert.deepInclude(byId.get('jira-sync'), { listedBy: '127.0.0.1', install: 'npm:jira-sync@1.0.0' })
            assert.isNull(byId.get('plugin-manager')?.listedBy)

            // Each source has its own cache: a second read inside the age fetches neither again.
            yield* kernel.invoke(pluginsCatalog, {})
            assert.deepStrictEqual(yield* Ref.get(hosts.hits), { a: 1, b: 1 })
            const cached = yield* fs.readDirectory(path.join(dirs.home, 'cache', 'plugin-index'))
            assert.strictEqual(cached.length, 2)

            // One source fetched again says what arrived since its previous copy, and leaves the other on its cache.
            yield* Ref.set(hosts.arrived, ['arrived-by-refresh'])
            const refreshed = yield* kernel.invoke(pluginsCatalogSources, { refresh: true, source: 'team' })
            assert.deepStrictEqual(
              refreshed.sources.map(each => [each.name, each.state, each.releases, each.new]),
              [
                ['team', 'fresh', 3, 1],
                ['127.0.0.1', 'fresh', 2, 0],
              ],
            )
            assert.deepStrictEqual(yield* Ref.get(hosts.hits), { a: 2, b: 1 }, 'only the named source was fetched')
            assert.isTrue((yield* kernel.invoke(pluginsCatalog, {})).entries.some(entry => entry.id === 'arrived-by-refresh'))
            const notASource = yield* Effect.flip(kernel.invoke(pluginsCatalogSources, { refresh: true, source: 'nowhere' }))
            assert.include(notASource.message, 'nowhere')

            // One source down: its row says so with the last good fetch, the other still answers fresh.
            yield* Ref.set(hosts.up, { a: true, b: false })
            const halfDown = yield* kernel.invoke(pluginsCatalog, { refresh: true })
            assert.deepStrictEqual(
              halfDown.sources.map(each => each.state),
              ['fresh', 'stale'],
            )
            assert.strictEqual(halfDown.sources[1]?.fetchedAt, both.sources[1]?.fetchedAt)
            assert.include(halfDown.sources[1]?.detail ?? '', 'did not answer')
            assert.isTrue(halfDown.entries.some(entry => entry.id === 'jira-sync'))

            // A source that never answered and has no copy: one quiet row, never a failed query.
            const nowhere = `${hosts.b.replace('/b/', '/c/')}`
            yield* kernel.invoke(pluginsCatalogAddSource, { url: nowhere, name: 'nowhere' })
            // The write reloads the manager; the copies on disk still answer inside their age.
            const listed = yield* kernel.invoke(pluginsCatalogSources, {})
            assert.deepStrictEqual(
              listed.sources.map(each => [each.name, each.state]),
              [
                ['team', 'fresh'],
                ['127.0.0.1', 'fresh'],
                ['nowhere', 'unreachable'],
              ],
            )
            const duplicate = yield* Effect.flip(kernel.invoke(pluginsCatalogAddSource, { url: hosts.a }))
            assert.include(duplicate.message, 'already')

            yield* kernel.invoke(pluginsCatalogRemoveSource, { source: 'team' })
            const after = yield* kernel.invoke(pluginsCatalog, {})
            assert.deepStrictEqual(
              after.sources.map(each => each.name),
              ['127.0.0.1', 'nowhere'],
            )
            assert.deepInclude(
              after.entries.find(entry => entry.id === 'shared'),
              { name: 'Shared from B', listedBy: '127.0.0.1' },
            )
            assert.isFalse(after.entries.some(entry => entry.id === 'linear-sync'))
            const unknown = yield* Effect.flip(kernel.invoke(pluginsCatalogRemoveSource, { source: 'team' }))
            assert.include(unknown.message, 'team')
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    boots,
  )

  it('resolves github: sources to their raw URL and refuses plain http off this machine', () => {
    assert.strictEqual(PluginIndex.resolveSource('github:someone/plugins'), 'https://raw.githubusercontent.com/someone/plugins/HEAD/notrecode.catalog.json')
    assert.strictEqual(
      PluginIndex.resolveSource('github:someone/plugins#v2:registry/team.json'),
      'https://raw.githubusercontent.com/someone/plugins/v2/registry/team.json',
    )
    assert.strictEqual(PluginIndex.resolveSource('https://example.com/c.json'), 'https://example.com/c.json')
    assert.strictEqual(PluginIndex.resolveSource('http://127.0.0.1:8080/c.json'), 'http://127.0.0.1:8080/c.json')
    assert.isNull(PluginIndex.resolveSource('http://example.com/c.json'))
    assert.isNull(PluginIndex.resolveSource('github:nobody'))
    assert.isNull(PluginIndex.resolveSource('ftp://example.com/c.json'))
    assert.strictEqual(PluginIndex.nameOf({ url: 'github:someone/plugins#v2' }), 'someone/plugins')
    assert.strictEqual(PluginIndex.nameOf({ url: PluginIndex.defaultUrl }), 'notrecode')
    assert.strictEqual(PluginIndex.nameOf({ url: 'https://plugins.example.com/c.json', name: 'Team' }), 'Team')
  })
})
