import { defineOperation } from '@maocode/kernel'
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
   * Origins whose page registers tools, as `scheme://host:port`; `*` as the port matches any port. Default: the
   * loopback origins. A hosted or LAN origin is an explicit opt-in: add it here.
   */
  origins: Schema.optionalKey(Schema.Array(OriginPattern).check(Schema.isMaxLength(64))),
  /** Register the exposed kernel operations as tools. Default true. */
  operations: Schema.optionalKey(Schema.Boolean),
  /** Register the page actions (open, close, split, move panels; open a thread, settings, the palette…) and `page.state`. Default true. */
  pageActions: Schema.optionalKey(Schema.Boolean),
})
export type WebMcpOptions = typeof WebMcpOptions.Type

export const PageAccess = Schema.Struct({
  /** Whether a page served from this origin registers any tool. */
  allowed: Schema.Boolean,
  /** Why not, and what to change; empty when allowed. */
  reason: Schema.String,
  operations: Schema.Boolean,
  pageActions: Schema.Boolean,
})
export type PageAccess = typeof PageAccess.Type

export const webmcpPage = defineOperation({
  id: 'webmcp.page',
  kind: 'query',
  description:
    'What the web UI served from `origin` registers as WebMCP tools: whether that origin is allowed (`webmcp.origins`), and whether the exposed operations and the page actions are on. The page asks once when it finds `document.modelContext`. Read-only.',
  input: Schema.Struct({ origin: Schema.String.check(Schema.isMaxLength(512)) }),
  output: PageAccess,
})

export const operations = [webmcpPage] as const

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
