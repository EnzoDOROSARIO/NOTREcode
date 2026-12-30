import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Effect, Exit, type Scope } from 'effect'
import type { WebToolsConfig } from '../src/config.ts'
import { webFetch } from '../src/contracts.ts'
import { webToolsPlugin, type WebToolsOptions } from '../src/plugin.ts'
import { paperPages, paperTitle } from './fixtures/pdf.ts'
import { site } from './fixtures/site.ts'

const kernelWith = (options: WebToolsOptions) => makeKernel([webToolsPlugin({ expose: false, ...options })])

const local = (fetch: WebToolsConfig['fetch'] = {}): WebToolsConfig => ({ fetch: { allowHosts: ['127.0.0.1'], ...fetch } })

const live = (name: string, body: () => Effect.Effect<void, unknown, Scope.Scope>) => it.live(name, () => Effect.scoped(body()))

const failureOf = <A, E>(exit: Exit.Exit<A, E>) => {
  if (Exit.isSuccess(exit)) throw new Error(`expected a failure, got ${JSON.stringify(exit.value)}`)
  const error = exit.cause.reasons.find(reason => reason._tag === 'Fail')
  if (error === undefined || error._tag !== 'Fail') throw new Error('expected a typed failure')
  return error.error
}

describe('web.fetch reads the text of a PDF', () => {
  live('reads a two-page PDF page by page: both pages, the title, and the same text as markdown or text', () =>
    Effect.gen(function* () {
      const server = yield* site
      const kernel = yield* kernelWith({ config: local() })
      const url = `${server.baseUrl}/paper.pdf`
      const markdown = yield* kernel.invoke(webFetch, { url })
      const text = yield* kernel.invoke(webFetch, { url, format: 'text' })

      assert.strictEqual(markdown.contentType, 'application/pdf')
      assert.strictEqual(markdown.title, paperTitle)
      assert.strictEqual(markdown.truncated, false)
      assert.strictEqual(markdown.content, `[page 1 of 2]\n${paperPages[0]}\n\n[page 2 of 2]\n${paperPages[1]}`)
      assert.include(markdown.content, 'accuracy falls to 56.7%')
      assert.strictEqual(text.format, 'text')
      assert.strictEqual(text.content, markdown.content)
    }),
  )

  live('pages picks one page, and a range past the end reads to the last page', () =>
    Effect.gen(function* () {
      const server = yield* site
      const kernel = yield* kernelWith({ config: local() })
      const url = `${server.baseUrl}/paper.pdf`
      const second = yield* kernel.invoke(webFetch, { url, pages: '2' })
      assert.strictEqual(second.content, `[page 2 of 2]\n${paperPages[1]}`)
      assert.strictEqual(second.truncated, false)

      const rest = yield* kernel.invoke(webFetch, { url, pages: '2-9' })
      assert.strictEqual(rest.content, second.content)
      assert.strictEqual(rest.truncated, false)
    }),
  )

  live('a page or range the PDF does not have fails with its page count and an example', () =>
    Effect.gen(function* () {
      const server = yield* site
      const kernel = yield* kernelWith({ config: local() })
      const url = `${server.baseUrl}/paper.pdf`
      for (const pages of ['0', '2-1', '5']) {
        const error = failureOf(yield* Effect.exit(kernel.invoke(webFetch, { url, pages })))
        assert(error._tag === 'WebFetchFailed')
        assert.strictEqual(error.reason, 'unsupported-content')
        assert.include(error.message, '2-page', `pages ${pages}`)
        assert.include(error.hint, '"1-2"', `pages ${pages}`)
      }
    }),
  )

  live('a cached PDF is a hit, and another pages value reads it with no new request', () =>
    Effect.gen(function* () {
      const server = yield* site
      const kernel = yield* kernelWith({ config: local() })
      const url = `${server.baseUrl}/paper.pdf`
      const first = yield* kernel.invoke(webFetch, { url })
      assert.strictEqual(first.cache, 'miss')

      const again = yield* kernel.invoke(webFetch, { url })
      assert.strictEqual(again.cache, 'hit')
      assert.strictEqual(again.content, first.content)

      const one = yield* kernel.invoke(webFetch, { url, pages: '1' })
      assert.strictEqual(one.cache, 'hit')
      assert.strictEqual(one.content, `[page 1 of 2]\n${paperPages[0]}`)
      assert.lengthOf(server.hits('/paper.pdf'), 1, 'the PDF was requested once')
    }),
  )

  live('reads application/octet-stream as a PDF only when the path ends in .pdf, in any letter case', () =>
    Effect.gen(function* () {
      const server = yield* site
      const kernel = yield* kernelWith({ config: local() })
      const named = yield* kernel.invoke(webFetch, { url: `${server.baseUrl}/files/paper.pdf` })
      assert.strictEqual(named.title, paperTitle)
      assert.include(named.content, 'accuracy falls to 56.7%')

      const upper = yield* kernel.invoke(webFetch, { url: `${server.baseUrl}/files/Paper.PDF` })
      assert.strictEqual(upper.title, paperTitle)

      const other = failureOf(yield* Effect.exit(kernel.invoke(webFetch, { url: `${server.baseUrl}/files/paper.bin` })))
      assert(other._tag === 'WebFetchFailed')
      assert.strictEqual(other.reason, 'unsupported-content')
      assert.include(other.message, 'application/octet-stream')
    }),
  )

  live('a PDF over the limit, a damaged one, one with no text and format raw each fail with their own hint', () =>
    Effect.gen(function* () {
      const server = yield* site
      const bounded = yield* kernelWith({ config: local({ maxBytes: 1_024 }) })
      const over = failureOf(yield* Effect.exit(bounded.invoke(webFetch, { url: `${server.baseUrl}/big.pdf` })))
      assert(over._tag === 'WebFetchFailed')
      assert.strictEqual(over.reason, 'unsupported-content')
      assert.include(over.message, 'larger than 1024 bytes')
      assert.include(over.hint, 'fetch.maxBytes')

      const kernel = yield* kernelWith({ config: local() })
      const damaged = failureOf(yield* Effect.exit(kernel.invoke(webFetch, { url: `${server.baseUrl}/damaged.pdf` })))
      assert(damaged._tag === 'WebFetchFailed')
      assert.strictEqual(damaged.reason, 'unsupported-content')
      assert.include(damaged.message, 'damaged')
      assert.include(damaged.hint, 'browser')

      const scanned = failureOf(yield* Effect.exit(kernel.invoke(webFetch, { url: `${server.baseUrl}/scan.pdf` })))
      assert(scanned._tag === 'WebFetchFailed')
      assert.strictEqual(scanned.reason, 'unsupported-content')
      assert.include(scanned.message, 'no text')
      assert.include(scanned.hint, 'HTML version')

      const raw = failureOf(yield* Effect.exit(kernel.invoke(webFetch, { url: `${server.baseUrl}/paper.pdf`, format: 'raw' })))
      assert(raw._tag === 'WebFetchFailed')
      assert.strictEqual(raw.reason, 'unsupported-content')
      assert.include(raw.hint, 'format')
    }),
  )

  live('maxChars cuts a PDF and sets truncated', () =>
    Effect.gen(function* () {
      const server = yield* site
      const kernel = yield* kernelWith({ config: local() })
      const url = `${server.baseUrl}/paper.pdf`
      const full = yield* kernel.invoke(webFetch, { url })
      const cut = yield* kernel.invoke(webFetch, { url, maxChars: 100 })
      assert.strictEqual(cut.content.length, 100)
      assert.strictEqual(cut.content, full.content.slice(0, 100))
      assert.strictEqual(cut.truncated, true)
    }),
  )
})
