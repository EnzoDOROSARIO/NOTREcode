import { Context, Effect, Schema } from 'effect'
import type { HttpClient } from 'effect/http'
import { defaultDevtools, type PageChannel, PageUnavailable } from './contracts.ts'
import { Devtools } from './devtools.ts'
import { pageTools } from './driver.ts'

/**
 * What `page.tools` and `page.call` do, next to the contract: attach to an open page (`./devtools`), ask the page's
 * own `getTools`/`executeTool` through `./driver`, and turn a page that is not ready yet into a failure with a
 * recovery hint. The CLI command, the agent tool and the MCP tool run these two functions, so they cannot disagree.
 */

/** What a plugin generation knows about the page channel: `webmcp.devtools` and an HTTP client for `/json/list`. */
export interface PageChannelSettings {
  readonly devtools: string
  readonly http: Context.Context<HttpClient.HttpClient>
}

const unreachable = (action: string, error: unknown) =>
  new PageUnavailable({
    message: `${action}: ${error instanceof Error ? error.message : String(error)}`,
    hint: 'Fix what the page said and retry; `mao page tools` lists the exact tool names, their descriptions and input schemas.',
  })

/** A driver call (a Promise in the page) as an Effect, its rejection as a `PageUnavailable`. */
const pageCall = <A>(action: string, run: () => Promise<A>): Effect.Effect<A, PageUnavailable> =>
  Effect.tryPromise({ try: run, catch: error => unreachable(action, error) })

const endpointOf = (input: PageChannel, settings: PageChannelSettings) => input.devtools ?? settings.devtools ?? defaultDevtools

export const runPageTools = (options: { readonly input: PageChannel; readonly channel: PageChannelSettings }) => {
  const endpoint = endpointOf(options.input, options.channel)
  return Devtools.withPage({ endpoint, page: options.input.page, action: 'page.tools' }, page =>
    Effect.gen(function* () {
      const driver = pageTools(page)
      let tools = yield* pageCall('page.tools', () => driver.list())
      // The page may still be booting (a `--launch` browser), and the bridge registers its tools in a burst of
      // `toolchange` events: wait for the first tool, then for the burst to go quiet, before listing the whole set.
      if (tools.length === 0) {
        yield* pageCall('page.tools (waiting for the page to register tools)', () => driver.readyAny({ timeoutMillis: 10_000 }))
      }
      yield* pageCall('page.tools (waiting for the page to finish registering tools)', () => driver.settled({ quietMillis: 150, timeoutMillis: 10_000 }))
      tools = yield* pageCall('page.tools', () => driver.list())
      if (tools.length === 0)
        return yield* new PageUnavailable({
          message: `the maocode page at ${page.target.url} registered no tools`,
          hint: 'Its origin must be allowed (`mao webmcp page <origin>`; loopback and this installation’s own origins are) and webmcp must be on there, with page actions or operations enabled.',
        })
      return { devtools: endpoint, page: page.target, tools }
    }),
  ).pipe(Effect.provideContext(options.channel.http), Effect.withSpan('page tools', { attributes: { devtools: endpoint } }))
}

export const runPageCall = (options: {
  readonly input: PageChannel & { readonly tool: string; readonly input?: Readonly<Record<string, Schema.Json>> | undefined }
  readonly channel: PageChannelSettings
}) => {
  const endpoint = endpointOf(options.input, options.channel)
  const tool = options.input.tool
  return Devtools.withPage({ endpoint, page: options.input.page, action: `page.call ${tool}` }, page =>
    Effect.gen(function* () {
      const driver = pageTools(page)
      const names = yield* pageCall(`page.call ${tool}`, () => driver.names())
      if (!names.includes(tool)) {
        // A tool the page has not registered yet (a page still booting, or a hot reload): wait on its `toolchange` events.
        yield* pageCall(`page.call ${tool} (waiting for the page to register it)`, () => driver.ready([tool], { timeoutMillis: 10_000 }))
      }
      const answer = yield* pageCall(`page.call ${tool}`, () => driver.call(tool, options.input.input ?? {}))
      const text = answer.content.map(part => part.text).join('\n')
      if (answer.isError === true)
        return yield* new PageUnavailable({
          message: text,
          hint: 'The page refused the call: fix its input (`mao page tools` shows the tool’s input schema) and retry; a destructive page action needs `confirm: true`.',
        })
      const result: {
        readonly devtools: string
        readonly page: typeof page.target
        readonly tool: string
        readonly text: string
        structuredContent?: Schema.Json
      } = { devtools: endpoint, page: page.target, tool, text }
      if (answer.structuredContent !== undefined) result.structuredContent = answer.structuredContent
      return result
    }),
  ).pipe(Effect.provideContext(options.channel.http), Effect.withSpan('page call', { attributes: { devtools: endpoint, tool } }))
}
