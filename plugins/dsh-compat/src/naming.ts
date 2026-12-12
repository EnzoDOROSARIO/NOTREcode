/**
 * How DSH names become notrecode names. Shared by the runner (the child process that embeds Cordis) and the host side
 * (reports, imports), so both agree on every id without a round trip. No imports: the runner loads it before Effect.
 */

/** `@dshfiles/ui-styles` → `ui-styles`; the npm scope never reaches an id. */
const shortName = (packageName: string): string => packageName.replace(/^@[^/]+\//u, '').toLowerCase()

/** The notrecode plugin id an imported DSH package gets: `dsh-ui-styles`. */
const pluginIdOf = (packageName: string): string => `dsh-${shortName(packageName).replaceAll(/[^a-z0-9._-]/gu, '-')}`

/** `theme_get` → `themeGet`, `agent-sessions.list` → `agentSessionsList`: one segment, so the CLI path stays `notre dsh <plugin> <tool>`. */
const camelOf = (toolName: string): string =>
  toolName
    .split(/[^A-Za-z0-9]+/u)
    .filter(part => part.length > 0)
    .map((part, index) => (index === 0 ? part.charAt(0).toLowerCase() + part.slice(1) : part.charAt(0).toUpperCase() + part.slice(1)))
    .join('')

/**
 * The operation a DSH tool becomes: `<plugin id>.<tool>` (`dsh-ui-styles.themeGet`). The first segment is the plugin's
 * own id, so the generated CLI command lives under the plugin's own group (`notre dsh-ui-styles theme-get`): the CLI
 * refuses a third-party command under a built-in root such as `dsh`, and the `dsh-` prefix keeps it off native ids.
 */
const operationIdOf = (options: { readonly packageName: string; readonly toolName: string }): string =>
  `${pluginIdOf(options.packageName)}.${camelOf(options.toolName)}`

/** The agent tool name notrecode derives from an operation id (`plugins/agent-loop` `toolNameOf`), what a DSH guard sees for a foreign operation. */
const toolNameOf = (operationId: string): string => operationId.replaceAll(/[^A-Za-z0-9_-]/gu, '_').slice(0, 64)

const readVerbs = /(?:^|_)(?:get|list|search|read|overview|status|stats|check|inspect|sources|catalog|report|board|output|query|describe|view|show)(?:_|$)/u
const destructiveVerbs = /(?:^|_)(?:delete|remove|kill|clear|reset|drop|purge|unset)(?:_|$)/u

/**
 * DSH tools carry no read/write flag (dshx `method({ tool: { readOnly } })` is not on the registered tool), so the kind
 * is inferred: a description that says "read-only", or a read verb in the name, is a query; everything else is a
 * mutation, the safe default (a mutation's description tells agents it runs only when the user asked).
 */
const kindOf = (tool: { readonly name: string; readonly description: string }): 'query' | 'mutation' => {
  if (/read-only|read only|without (?:changing|writing)/iu.test(tool.description)) return 'query'
  return readVerbs.test(tool.name) && !destructiveVerbs.test(tool.name) ? 'query' : 'mutation'
}

const isDestructive = (toolName: string): boolean => destructiveVerbs.test(toolName)

/** Tools the dshx runtime adds to every plugin, not the plugin's own: skipped with this reason. */
const runtimeToolReason = (toolName: string): string | undefined =>
  toolName.startsWith('cordis_inspect_')
    ? 'dshx Inspect bridge tool, added by the DSH runtime to every plugin for development; notrecode inspects plugins with plugins.history and dsh.inspect'
    : undefined

/** Setting keys whose values are never copied or shown: DSH profiles may hold plaintext credentials. */
const secretKey = /secret|token|password|passwd|credential|api[-_]?key|apikey|private[-_]?key|auth|cookie|session[-_]?key/iu

const isSecretKey = (key: string): boolean => secretKey.test(key)

export const DshNaming = {
  shortName,
  pluginIdOf,
  camelOf,
  operationIdOf,
  toolNameOf,
  kindOf,
  isDestructive,
  runtimeToolReason,
  isSecretKey,
}
