import { Schema } from 'effect'

/**
 * The dev/test side of WebMCP: drives a page through its registered tools the way an agent does (`getTools`, then
 * `executeTool`), instead of CSS selectors. It takes anything with Playwright's `page.evaluate` shape, so a browser
 * test, a DevTools script or an agent harness can use it; the page needs native WebMCP
 * (`--enable-blink-features=WebMCP`) or the MCP-B polyfill.
 */
export interface Evaluates {
  readonly evaluate: <R, A>(pageFunction: (argument: A) => R | Promise<R>, argument: A) => Promise<R>
}

/** What a tool answered: MCP's `CallToolResult`, as the bridge returns it. */
export const ToolAnswer = Schema.Struct({
  content: Schema.Array(Schema.Struct({ type: Schema.String, text: Schema.String })),
  structuredContent: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
  isError: Schema.optionalKey(Schema.Boolean),
})
export type ToolAnswer = typeof ToolAnswer.Type

const decodeAnswer = Schema.decodeUnknownPromise(Schema.fromJsonString(ToolAnswer))
const decodeNames = Schema.decodeUnknownPromise(Schema.Array(Schema.String))

type Request =
  | { readonly _tag: 'names' }
  | { readonly _tag: 'ready'; readonly names: ReadonlyArray<string> }
  | { readonly _tag: 'call'; readonly tool: string; readonly input: Readonly<Record<string, unknown>> }

/** Runs in the page (Playwright serializes it alone, so it closes over nothing). */
const inPage = async (request: Request): Promise<unknown> => {
  const context: unknown = 'modelContext' in document ? document.modelContext : 'modelContext' in navigator ? navigator.modelContext : undefined
  if (!(context instanceof EventTarget) || !('getTools' in context) || typeof context.getTools !== 'function' || !('executeTool' in context))
    throw new Error('this page has no document.modelContext: launch Chromium with --enable-blink-features=WebMCP, or opt into the MCP-B polyfill')
  const getTools = context.getTools.bind(context)
  const tools = async (): Promise<ReadonlyArray<{ readonly name: string }>> => getTools()
  if (request._tag === 'names') return (await tools()).map(tool => tool.name).sort()
  if (request._tag === 'ready') {
    const present = async () => {
      const registered = new Set((await tools()).map(tool => tool.name))
      return request.names.every(name => registered.has(name))
    }
    // Listen before the first look: a registration landing while that look is pending would otherwise be missed.
    return new Promise((resolve, reject) => {
      const check = async () => {
        if (!(await present())) return
        context.removeEventListener('toolchange', onChange)
        resolve([])
      }
      const onChange = () => {
        check().catch(reject)
      }
      context.addEventListener('toolchange', onChange)
      onChange()
    })
  }
  const found = (await tools()).find(tool => tool.name === request.tool)
  if (found === undefined)
    throw new Error(`the page registered no tool named ${request.tool}: wait for it with ready([...]) first, or check names() for its exact name`)
  if (typeof context.executeTool !== 'function')
    throw new Error('this ModelContext cannot execute tools: use a browser whose WebMCP has executeTool (Chromium 150+) or the MCP-B polyfill')
  return context.executeTool(found, request.input)
}

export const pageTools = (page: Evaluates) => ({
  /** The names of the tools the page registered, sorted. */
  names: () => page.evaluate(inPage, { _tag: 'names' }).then(decodeNames),
  /** Settles once every named tool is registered, on the page's `toolchange` events (no polling). */
  ready: (names: ReadonlyArray<string>) => page.evaluate(inPage, { _tag: 'ready', names }).then(() => undefined),
  /** Calls one tool with `input`, as an agent does, and decodes its answer. */
  call: (tool: string, input: Readonly<Record<string, unknown>> = {}) => page.evaluate(inPage, { _tag: 'call', tool, input }).then(decodeAnswer),
})
