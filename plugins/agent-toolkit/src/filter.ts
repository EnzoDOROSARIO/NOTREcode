import type { ToolkitMcpServer, ToolkitPlugin, ToolkitReport, ToolkitSkill, ToolkitTool, ToolSource } from './contracts.ts'

/**
 * How the Agent toolkit narrows one `toolkit.describe` answer: the tab (All, Native, Plugins, MCP, Memory, Skills) picks
 * the sections and the tool source, the text matches a name, an owner or a description. Ported from
 * `@dshfiles/agent-toolkit` 0.1.0 (MIT, `src/toolkit-model.ts`: `SECTIONS_BY_FILTER`, `matches`, `tools`, `featureName`).
 *
 * The narrowing runs in the panel over the answer it holds, because a keystroke must not re-read 600 tools, every
 * skill folder and the next turn's prompt. It is presentation of one result, not a second answer: every row it keeps is
 * a row the operation returned, and this module is the one place its rule is written.
 */

const tabs = ['all', 'native', 'plugin', 'mcp', 'memory', 'skills'] as const
export type ToolkitTab = (typeof tabs)[number]

/**
 * Which tools by how the model reaches them: `always` the ones in every model call (offered up front, or loaded by a
 * `tools_search` in this thread), `search` the ones it finds through `tools_search` first.
 */
const offers = ['all', 'always', 'search'] as const
export type ToolkitOffer = (typeof offers)[number]

const offered = (tool: ToolkitTool, offer: ToolkitOffer): boolean =>
  offer === 'all' || (offer === 'search' ? tool.offer === 'deferred' : tool.offer !== 'deferred')

/** How many of these tools each offer keeps: the counts the segment shows. */
const offerCounts = (list: ReadonlyArray<ToolkitTool>) =>
  ({
    all: list.length,
    always: list.filter(tool => offered(tool, 'always')).length,
    search: list.filter(tool => offered(tool, 'search')).length,
  }) satisfies Record<ToolkitOffer, number>

type ToolkitSection = 'tools' | 'plugins' | 'mcp' | 'skills' | 'memory' | 'context'

const sectionsByTab = {
  all: ['tools', 'plugins', 'mcp', 'skills', 'memory', 'context'],
  native: ['tools', 'plugins'],
  plugin: ['tools', 'plugins'],
  mcp: ['tools', 'mcp'],
  memory: ['tools', 'memory', 'context'],
  skills: ['skills'],
} as const satisfies Record<ToolkitTab, ReadonlyArray<ToolkitSection>>

/** The plugins whose tools are the harness's own: what DSH called native. */
const nativeOwners: ReadonlySet<string> = new Set(['tools-core', 'agent-loop', 'runtime', 'plugin-host'])

const shows = (tab: ToolkitTab, section: ToolkitSection): boolean => {
  const sections: ReadonlyArray<ToolkitSection> = sectionsByTab[tab]
  return sections.includes(section)
}

/** Case-insensitive substring over the fields; an empty query keeps everything. */
const matches = (query: string, ...fields: ReadonlyArray<string | null | undefined>): boolean => {
  const needle = query.trim().toLowerCase()
  return needle === '' || fields.some(field => field?.toLowerCase().includes(needle) === true)
}

/** A person's name for a plugin id: `agent-presets` → `Agent presets`, `@scope/web-tools` → `Web tools`. */
const featureName = (owner: string): string => {
  const words = owner
    .replace(/^@[^/]+\//u, '')
    .replaceAll(/[-_]+/gu, ' ')
    .trim()
  return words === '' ? owner : words.charAt(0).toUpperCase() + words.slice(1)
}

const tabSource = { all: null, native: 'native', plugin: 'plugin', mcp: 'mcp', memory: 'memory', skills: null } satisfies Record<ToolkitTab, ToolSource | null>

const tools = (input: { readonly tools: ReadonlyArray<ToolkitTool>; readonly tab: ToolkitTab; readonly query: string }) => {
  const source: ToolSource | null = tabSource[input.tab]
  return input.tools.filter(
    tool => (source === null || tool.source === source) && matches(input.query, tool.name, tool.operation, tool.description, tool.owner, tool.ownerName),
  )
}

const plugins = (input: { readonly plugins: ReadonlyArray<ToolkitPlugin>; readonly tab: ToolkitTab; readonly query: string }) =>
  input.plugins.filter(
    plugin => (input.tab === 'native' ? plugin.native : input.tab === 'plugin' ? !plugin.native : true) && matches(input.query, plugin.id, plugin.name),
  )

const servers = (input: { readonly servers: ReadonlyArray<ToolkitMcpServer>; readonly query: string }) =>
  input.servers.filter(server => matches(input.query, server.name, ...server.tools))

const skills = (input: { readonly skills: ReadonlyArray<ToolkitSkill>; readonly query: string }) =>
  input.skills.filter(skill => matches(input.query, skill.name, skill.description, skill.pack))

/** What one tab, one text and one offer keep of a report; `null` stays `null` (unknown is not empty). */
const narrow = (input: { readonly report: ToolkitReport; readonly tab: ToolkitTab; readonly query: string; readonly offer?: ToolkitOffer }) => ({
  tools: tools({ tools: input.report.tools, tab: input.tab, query: input.query }).filter(tool => offered(tool, input.offer ?? 'all')),
  plugins: input.report.plugins === null ? null : plugins({ plugins: input.report.plugins, tab: input.tab, query: input.query }),
  mcp: input.report.mcp === null ? null : servers({ servers: input.report.mcp, query: input.query }),
  skills: input.report.skills === null ? null : skills({ skills: input.report.skills, query: input.query }),
})

/** `12`, `1.2k`, `12k`: an estimate as the panel prints it (DSH `context-model.ts` `formatTokens`). */
const formatTokens = (tokens: number): string => {
  if (tokens < 1_000) return String(tokens)
  const thousands = tokens / 1_000
  return `${thousands < 10 ? thousands.toFixed(1).replace(/\.0$/u, '') : String(Math.round(thousands))}k`
}

/** The toolkit's narrowing and wording, one owner for the panel and the read (`toolkit.ts` files a tool's source). */
export class ToolkitFilter {
  static readonly tabs = tabs
  static readonly offers = offers
  static readonly offerCounts = offerCounts
  static readonly nativeOwners = nativeOwners
  static readonly shows = shows
  static readonly featureName = featureName
  static readonly narrow = narrow
  static readonly formatTokens = formatTokens
}
