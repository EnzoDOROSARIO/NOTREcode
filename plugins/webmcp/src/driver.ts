import { Schema } from 'effect'
import type { Writable } from './contracts.ts'

/**
 * The dev/test side of WebMCP: drives a page through its registered tools the way an agent does (`getTools`, then
 * `executeTool`), instead of CSS selectors. It takes anything with Playwright's `page.evaluate` shape, so a browser
 * test, a DevTools script (`@notrecode/webmcp/devtools`), the `notre page` command or an agent harness can use it; the page
 * needs native WebMCP (`--enable-blink-features=WebMCP`) or the MCP-B polyfill.
 */
export interface Evaluates {
  readonly evaluate: <R, A>(pageFunction: (argument: A) => R | Promise<R>, argument: A) => Promise<R>
}

/** One tool as the page registered it, without its `execute` function: what `page.tools` reports. */
const ToolSummary = Schema.Struct({
  name: Schema.String,
  title: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  inputSchema: Schema.optionalKey(Schema.Json),
  readOnly: Schema.Boolean,
  consequential: Schema.Boolean,
})
type ToolSummary = typeof ToolSummary.Type

/** What a tool answered: MCP's `CallToolResult`, as the bridge returns it. */
export const ToolAnswer = Schema.Struct({
  content: Schema.Array(Schema.Struct({ type: Schema.String, text: Schema.String })),
  structuredContent: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
  isError: Schema.optionalKey(Schema.Boolean),
})
export type ToolAnswer = typeof ToolAnswer.Type

const decodeAnswer = Schema.decodeUnknownPromise(Schema.fromJsonString(ToolAnswer))
const decodeNames = Schema.decodeUnknownPromise(Schema.Array(Schema.String))
const decodeSummaries = Schema.decodeUnknownPromise(Schema.Array(ToolSummary))

/** How long a `ready`/`readyAny` waits on the page's `toolchange` events before saying what is missing. */
export interface WaitOptions {
  readonly timeoutMillis?: number | undefined
}

type Request =
  | { readonly _tag: 'names' }
  | { readonly _tag: 'list' }
  | { readonly _tag: 'ready'; readonly names: ReadonlyArray<string>; readonly timeoutMillis?: number | undefined }
  | { readonly _tag: 'readyAny'; readonly timeoutMillis?: number | undefined }
  | { readonly _tag: 'settled'; readonly quietMillis: number; readonly timeoutMillis?: number | undefined }
  | { readonly _tag: 'call'; readonly tool: string; readonly input: typeof Schema.Json.Type }

/** One registered tool as the page's `getTools()` reports it (a type only: `inPage` is serialized alone). */
interface RegisteredTool {
  readonly name: string
  readonly title?: string
  readonly description?: string
  readonly inputSchema?: typeof Schema.Json.Type
  readonly annotations?: { readonly readOnlyHint?: boolean; readonly consequentialHint?: boolean }
}

/**
 * Runs in the page (Playwright serializes it alone, so it closes over nothing). It answers with registered names, with
 * the tools as summaries, or with the called tool's own answer: JSON either way, which the caller decodes.
 */
const inPage = async (request: Request): Promise<typeof Schema.Json.Type> => {
  const context: unknown = 'modelContext' in document ? document.modelContext : 'modelContext' in navigator ? navigator.modelContext : undefined
  if (!(context instanceof EventTarget) || !('getTools' in context) || typeof context.getTools !== 'function' || !('executeTool' in context))
    throw new Error('this page has no document.modelContext: launch Chromium with --enable-blink-features=WebMCP, or opt into the MCP-B polyfill')
  const getTools = context.getTools.bind(context)
  const tools = async (): Promise<ReadonlyArray<RegisteredTool>> => getTools()
  if (request._tag === 'names') return (await tools()).map(tool => tool.name).sort()
  if (request._tag === 'list') {
    const registered: ReadonlyArray<RegisteredTool> = await getTools()
    return registered
      .map((tool: RegisteredTool) => {
        const optional: Writable<Pick<RegisteredTool, 'title' | 'description' | 'inputSchema'>> = {}
        if (tool.title !== undefined) optional.title = tool.title
        if (tool.description !== undefined) optional.description = tool.description
        if (tool.inputSchema !== undefined) optional.inputSchema = tool.inputSchema
        return {
          name: tool.name,
          ...optional,
          readOnly: tool.annotations?.readOnlyHint === true,
          consequential: tool.annotations?.consequentialHint === true,
        }
      })
      .sort((left: { readonly name: string }, right: { readonly name: string }) => left.name.localeCompare(right.name))
  }
  if (request._tag === 'settled') {
    // The bridge registers one tool per operation and per page action: a listing taken mid-burst sees a prefix. Settle
    // on the page's own `toolchange` events (a quiet window), never on a poll.
    return new Promise<ReadonlyArray<string>>((resolve, reject) => {
      let settled = false
      let quiet: ReturnType<typeof setTimeout> | undefined
      let limit: ReturnType<typeof setTimeout> | undefined
      const finish = (action: () => void) => {
        if (settled) return
        settled = true
        context.removeEventListener('toolchange', onChange)
        if (quiet !== undefined) clearTimeout(quiet)
        if (limit !== undefined) clearTimeout(limit)
        action()
      }
      const done = () => {
        tools()
          .then(registered => finish(() => resolve(registered.map(tool => tool.name))))
          .catch(error => finish(() => reject(error)))
      }
      const onChange = () => {
        if (quiet !== undefined) clearTimeout(quiet)
        quiet = setTimeout(done, request.quietMillis)
      }
      quiet = setTimeout(done, request.quietMillis)
      const timeout = request.timeoutMillis
      if (timeout !== undefined)
        limit = setTimeout(
          () =>
            finish(() =>
              reject(new Error(`the page kept registering tools for ${timeout} ms: reload it (or check its app finished loading), then run the command again`)),
            ),
          timeout,
        )
      context.addEventListener('toolchange', onChange)
    })
  }
  if (request._tag === 'ready' || request._tag === 'readyAny') {
    const everywhere = request._tag === 'ready'
    // Listen before the first look: a registration landing while that look is pending would otherwise be missed.
    return new Promise<ReadonlyArray<string>>((resolve, reject) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const finish = (action: () => void) => {
        if (settled) return
        settled = true
        context.removeEventListener('toolchange', onChange)
        if (timer !== undefined) clearTimeout(timer)
        action()
      }
      const check = async () => {
        const registered = [...new Set((await tools()).map(tool => tool.name))]
        const missing = everywhere ? request.names.filter(name => !registered.includes(name)) : []
        const satisfied = everywhere ? missing.length === 0 : registered.length > 0
        if (!satisfied) return
        finish(() => resolve(registered))
      }
      const onChange = () => {
        check().catch(error => finish(() => reject(error)))
      }
      const timeout = request.timeoutMillis
      if (timeout !== undefined)
        timer = setTimeout(
          () =>
            finish(() =>
              reject(
                new Error(
                  everywhere
                    ? `the page registered no ${request.names.length === 1 ? 'tool' : 'tools'} ${request.names.join(', ')} within ${timeout} ms: check the name with page.state or the page's other tools, and that webmcp is on for its origin`
                    : `the page registered no tools within ${timeout} ms: is this the NOTREcode web UI, is webmcp on, and does \`notre webmcp page <origin>\` allow its origin?`,
                ),
              ),
            ),
          timeout,
        )
      context.addEventListener('toolchange', onChange)
      onChange()
    })
  }
  const found = (await tools()).find(tool => tool.name === request.tool)
  if (found === undefined) throw new Error(`the page registered no tool named ${request.tool}: call ready([...]) first, or names() for its exact name`)
  if (typeof context.executeTool !== 'function')
    throw new Error('this ModelContext cannot execute tools: use a browser whose WebMCP has executeTool (Chromium 150+) or the MCP-B polyfill')
  return context.executeTool(found, request.input)
}

export const pageTools = (page: Evaluates) => ({
  /** The names of the tools the page registered, sorted. */
  names: () => page.evaluate(inPage, { _tag: 'names' }).then(decodeNames),
  /** The tools the page registered, sorted by name: title, description, input schema and annotations, no `execute`. */
  list: () => page.evaluate(inPage, { _tag: 'list' }).then(decodeSummaries),
  /** Settles once every named tool is registered, on the page's `toolchange` events (no polling). */
  ready: (names: ReadonlyArray<string>, options: WaitOptions = {}) =>
    page.evaluate(inPage, { _tag: 'ready', names, timeoutMillis: options.timeoutMillis }).then(() => undefined),
  /** Settles once the page registered any tool, and answers with the names: a page that is still booting registers them late. */
  readyAny: (options: WaitOptions = {}) => page.evaluate(inPage, { _tag: 'readyAny', timeoutMillis: options.timeoutMillis }).then(decodeNames),
  /**
   * Settles once the page has stopped registering tools for `quietMillis` (on its `toolchange` events), and answers with
   * the names registered then: a listing taken mid-registration sees only a prefix of them.
   */
  settled: (options: { readonly quietMillis?: number | undefined; readonly timeoutMillis?: number | undefined } = {}) =>
    page.evaluate(inPage, { _tag: 'settled', quietMillis: options.quietMillis ?? 150, timeoutMillis: options.timeoutMillis }).then(decodeNames),
  /** Calls one tool with `input`, as an agent does, and decodes its answer. */
  call: (tool: string, input: typeof Schema.Json.Type = {}) => page.evaluate(inPage, { _tag: 'call', tool, input }).then(decodeAnswer),
})
