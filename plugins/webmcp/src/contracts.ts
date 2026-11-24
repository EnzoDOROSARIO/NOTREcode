import { defineOperation } from '@maocode/kernel'
import { ToolSurface } from '@maocode/mcp/contracts'
import { Result, Schema } from 'effect'

/**
 * WebMCP (https://webmachinelearning.github.io/webmcp/): a page registers tools on `document.modelContext` and an agent
 * in or next to the browser calls them. This plugin makes the maocode web UI such a page: every operation exposed to
 * the page's participant (the palette's `tools.list`) and every page action the shell and its layout declare become
 * tools, from those single declarations. Schema-only, so the page and the CLI import it without the plugin.
 */

/** The loopback origins a fresh installation lets the page register tools on: the dev and local apps, any port. */
export const defaultOrigins: ReadonlyArray<string> = ['http://localhost:*', 'http://127.0.0.1:*', 'http://[::1]:*', 'https://localhost:*']

const OriginPattern = Schema.String.check(Schema.isPattern(/^https?:\/\/[^/\s]+$/u), Schema.isMaxLength(256))

export const WebMcpOptions = Schema.Struct({
  /**
   * Origins whose page registers tools, as `scheme://host:port`; `*` as the port matches any port. The list replaces the
   * defaults: loopback and every origin this installation itself serves (`server.host:server.port`, a wildcard bind's LAN
   * addresses, `federation.publicUrl`). Another origin (another machine's UI, a hosted build) is an explicit opt-in.
   */
  origins: Schema.optionalKey(
    Schema.Array(OriginPattern).check(Schema.isMaxLength(64)).annotate({
      description:
        'Origins whose page registers WebMCP tools, as `scheme://host[:port]` (`:*` matches any port). Replaces the defaults: loopback, and the origins this installation serves (server.host:server.port, a wildcard bind’s LAN addresses, federation.publicUrl). Add a hosted or foreign origin here.',
    }),
  ),
  /** Register the exposed kernel operations as tools. Default true. */
  operations: Schema.optionalKey(
    Schema.Boolean.annotate({ description: 'Register the exposed kernel operations as WebMCP tools for the page’s participant. Default true.' }),
  ),
  /** Register the page actions (open, close, split, move panels; open a thread, settings, the palette…) and `page.state`. Default true. */
  pageActions: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: 'Register the page actions (panels, threads, settings, palette, theme) and the read-only `page.state` as tools. Default true.',
    }),
  ),
  /**
   * Which exposed operations the page registers (`tools.surface`, channel `webmcp`): `auto` (default) registers every one
   * while they fit 40 tools and ~10k tokens, past that a core, the tools of the panels open now, and tools.search,
   * tools.describe and tools.call, which reach every other one. Page actions are always registered.
   */
  surface: Schema.optionalKey(
    ToolSurface.annotate({
      description:
        'Which exposed operations the page registers as WebMCP tools: `mode` auto (default: all while they fit maxTools 40 and maxTokens 10000, else a core plus the open panels’ tools and tools.search/describe/call), flat or progressive; `core` lists ids or prefix.* always registered.',
    }),
  ),
  /**
   * The Chrome DevTools endpoint `page.tools` and `page.call` attach to when they get no `devtools` input: the port of a
   * Chrome started with `--remote-debugging-port`, or its `ws://` page URL. Default `http://127.0.0.1:9222`.
   */
  devtools: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/^(?:https?|wss?):\/\/[^\s]+$/u), Schema.isMaxLength(512)).annotate({
      description:
        'The Chrome DevTools endpoint the page channel attaches to: `http://127.0.0.1:9222` for a Chrome started with --remote-debugging-port=9222, or a ws:// page URL. Default `http://127.0.0.1:9222`.',
    }),
  ),
})
export type WebMcpOptions = typeof WebMcpOptions.Type

/** The endpoint `page.tools` / `page.call` use when neither their input nor `webmcp.devtools` names one. */
export const defaultDevtools = 'http://127.0.0.1:9222'

/**
 * How the page channel finds the browser: the Chrome DevTools endpoint (`--devtools`; `webmcp.devtools` otherwise), and
 * which of its open pages to drive when several are attached (`--page`, a URL, title or target id substring).
 */
export const PageChannel = Schema.Struct({
  devtools: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/^(?:https?|wss?):\/\/[^\s]+$/u), Schema.isMaxLength(512)).annotate({
      description: 'Chrome DevTools endpoint: `http://127.0.0.1:9222` (a Chrome with --remote-debugging-port=9222) or a `ws://` page URL.',
    }),
  ),
  page: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(512)).annotate({ description: 'Which open page to drive: a URL, title or target id substring.' }),
  ),
})
export type PageChannel = typeof PageChannel.Type

/** The page a call went through, for the answer. */
export const PageTarget = Schema.Struct({ id: Schema.String, title: Schema.String, url: Schema.String })
export type PageTarget = typeof PageTarget.Type

/** One tool the page registered, as `getTools()` reports it: named `page.<action>` or by the operation id. */
export const PageTool = Schema.Struct({
  name: Schema.String,
  title: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  readOnly: Schema.Boolean,
  consequential: Schema.Boolean,
  inputSchema: Schema.optionalKey(Schema.Json),
})
export type PageTool = typeof PageTool.Type

/** Why the page channel could not reach a page or one of its tools; `hint` says what to change. */
export class PageUnavailable extends Schema.TaggedError<PageUnavailable>()('PageUnavailable', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export const PageAccess = Schema.Struct({
  /** Whether a page served from this origin registers any tool. */
  allowed: Schema.Boolean,
  /** Why not, and what to change; empty when allowed. */
  reason: Schema.String,
  operations: Schema.Boolean,
  pageActions: Schema.Boolean,
  /** `webmcp.surface`: the page passes it to `tools.surface` with the panels it shows. */
  surface: ToolSurface,
  /** The origin patterns in effect: loopback, the origins this installation serves, and `webmcp.origins` when set. */
  origins: Schema.Array(Schema.String),
})
export type PageAccess = typeof PageAccess.Type

export const webmcpPage = defineOperation({
  id: 'webmcp.page',
  kind: 'query',
  description:
    'What the web UI served from `origin` registers as WebMCP tools: whether that origin is allowed (`webmcp.origins`, plus loopback and the origins this installation serves), whether the exposed operations and the page actions are on, and every pattern in effect. The page asks once when it finds `document.modelContext`. Read-only.',
  input: Schema.Struct({ origin: Schema.String.check(Schema.isMaxLength(512)) }),
  output: PageAccess,
})

export const pageToolsOp = defineOperation({
  id: 'page.tools',
  kind: 'query',
  description:
    'The tools an open maocode web page registered on `document.modelContext`: its page actions (`page.state`, `page.layout.open`, …) and the exposed operations. Attaches to a Chrome started with --remote-debugging-port over the DevTools protocol (`devtools`, default `webmcp.devtools`), as an agent next to the browser, the CLI and a test do. `page` picks one page when several are open. Read-only.',
  input: PageChannel,
  output: Schema.Struct({ devtools: Schema.String, page: PageTarget, tools: Schema.Array(PageTool) }),
  error: PageUnavailable,
})

export const pageCallOp = defineOperation({
  id: 'page.call',
  kind: 'mutation',
  description:
    'Calls one tool an open maocode web page registered (`page.tools` lists them; `page.state`, `page.layout.*`, `page.palette.*` or an exposed operation id), driving that page over the Chrome DevTools protocol. `input` is the tool input: `{}` for `page.state` and most layout actions. A page action changes the UI exactly as a click or a key would; an operation runs through the page’s own connection, so its exposure, guards and approvals apply. Runs only when the user asked.',
  input: Schema.Struct({
    ...PageChannel.fields,
    tool: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(128)).annotate({ description: 'The tool name, as `page.tools` lists it.' }),
    input: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json).annotate({ description: 'The tool input as a JSON object; `{}` when omitted.' })),
  }),
  output: Schema.Struct({
    devtools: Schema.String,
    page: PageTarget,
    tool: Schema.String,
    text: Schema.String,
    structuredContent: Schema.optionalKey(Schema.Json),
  }),
  error: PageUnavailable,
})

export const operations = [webmcpPage, pageToolsOp, pageCallOp] as const

/**
 * A UI-only action, declared once next to the Messages it sends: the bridge registers it as the tool `page.<name>`
 * with `input` as its JSON Schema. `messages` decodes the agent's JSON and returns the Messages the page dispatches,
 * as if the user had clicked, or the reason the input was refused. `@maocode/docklayout` declares its own with the
 * same shape (`layoutActions`), without depending on this plugin.
 */
export interface PageAction<Message> {
  readonly name: string
  readonly title: string
  readonly description: string
  readonly input: Schema.Top
  readonly readOnly?: boolean
  readonly destructive?: boolean
  readonly messages: (input: unknown) => ReadonlyArray<Message> | string
}

/** Declares a page action: `messages` receives the decoded input, so it sees the Schema's type. */
export const pageAction = <S extends Schema.Top & Schema.ConstraintDecoder<unknown>, Message>(options: {
  readonly name: string
  readonly title: string
  readonly description: string
  readonly input: S
  readonly readOnly?: boolean
  readonly destructive?: boolean
  readonly messages: (input: S['Type']) => ReadonlyArray<Message>
}): PageAction<Message> => {
  const decode = Schema.decodeUnknownResult(options.input)
  return {
    name: options.name,
    title: options.title,
    description: options.description,
    input: options.input,
    ...(options.readOnly === undefined ? {} : { readOnly: options.readOnly }),
    ...(options.destructive === undefined ? {} : { destructive: options.destructive }),
    messages: input => Result.match(decode(input), { onFailure: error => error.message, onSuccess: options.messages }),
  }
}

/** Page tools are named `page.<action>`; kernel operations keep their ids, so the two never collide. */
export const pageToolPrefix = 'page.'

/** The correlation id prefix of every call a WebMCP tool makes: the decisions log and traces show `webmcp:<tool>:<n>`. */
export const correlationPrefix = 'webmcp:'

/** The `localStorage` key a browser without native WebMCP sets to `mcp-b` to load the MCP-B polyfill. */
export const polyfillKey = 'maocode.webmcp.polyfill'
