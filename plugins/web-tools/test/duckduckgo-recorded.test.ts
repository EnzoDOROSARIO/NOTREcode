import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { parseDuckDuckGo } from '../src/duckduckgo.ts'

/**
 * plans/17 WT3: the DuckDuckGo provider scrapes markup, and every other test in this plugin parses a page written by
 * hand. This parses a page the real endpoint answered on 2026-11-30, saved verbatim in
 * `fixtures/recorded/duckduckgo-html-2026-11-30.html` (`fixtures/recorded/README.md` holds the command, date and digest).
 * The test never touches the network: the recorded bytes are what the selectors must keep reading.
 */
const recordedFile = 'fixtures/recorded/duckduckgo-html-2026-11-30.html'

const recordedPage = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  return yield* fs.readFileString(path.join(import.meta.dirname, recordedFile))
})

describe('the DuckDuckGo scraper against a recorded real page', () => {
  it.live('reads every organic block into an absolute target URL and a title', () =>
    Effect.gen(function* () {
      const hits = parseDuckDuckGo(yield* recordedPage)
      assert.strictEqual(hits.length, 10, 'the recorded page holds ten organic results: a different count means the markup changed')
      for (const hit of hits) {
        assert.match(hit.url, /^https?:\/\//u, `the target is absolute: ${hit.url}`)
        assert.notInclude(hit.url, 'uddg=', 'the result link is unwrapped, not the duckduckgo.com redirect')
        assert.isAbove(hit.title.trim().length, 0, `every result has a title: ${hit.url}`)
        assert.isAbove(hit.snippet.trim().length, 0, `every result has a snippet: ${hit.url}`)
      }
      const [first] = hits
      assert.strictEqual(first?.url, 'https://effect.website/')
      assert.strictEqual(first?.title, 'Effect | TypeScript for the AI Era')
      assert.include(first?.snippet ?? '', 'typed errors', 'the snippet is the page text, not a link title')
      assert.deepStrictEqual(
        hits.slice(0, 3).map(hit => hit.url),
        ['https://effect.website/', 'https://github.com/Effect-TS/effect', 'https://www.npmjs.com/package/effect'],
        'the order the page lists, which the provider keeps',
      )
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('skips the wrapper and the chrome the page carries around each result', () =>
    Effect.gen(function* () {
      const hits = parseDuckDuckGo(yield* recordedPage)
      assert.notInclude(hits.map(hit => hit.title).join('\n'), 'duckduckgo.com', 'the wrapper link is not a result of its own')
      assert.notMatch(
        hits.map(hit => hit.snippet).join('\n'),
        /<\/?[a-z][a-z0-9]*\s*\/?>/iu,
        'the snippet text carries no markup tags (a result about `Effect<Success, Error>` keeps its angle brackets)',
      )
      assert.strictEqual(new Set(hits.map(hit => hit.url)).size, hits.length, 'no result is listed twice')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
