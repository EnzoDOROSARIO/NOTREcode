import { Option, Schema } from 'effect'
import type { CatalogRegistry, Command, Registry, Setting } from './collect.ts'

/**
 * How the profile builder edits a setting: a switch, a choice, a bounded number, free text, or raw JSON for
 * structured values (lists of accounts, rules) it does not try to model.
 */
const SettingControl = Schema.Union([
  Schema.TaggedStruct('Boolean', {}),
  Schema.TaggedStruct('Choice', { choices: Schema.Array(Schema.String) }),
  Schema.TaggedStruct('Number', { integer: Schema.Boolean, minimum: Schema.NullOr(Schema.Number), maximum: Schema.NullOr(Schema.Number) }),
  Schema.TaggedStruct('Text', {}),
  Schema.TaggedStruct('Json', {}),
])
type SettingControl = typeof SettingControl.Type

export const CatalogSetting = Schema.Struct({
  key: Schema.String,
  path: Schema.Array(Schema.String),
  description: Schema.String,
  scopes: Schema.Array(Schema.String),
  apply: Schema.String,
  secret: Schema.Boolean,
  /** `null` when the plugin decides at runtime (no registry default). */
  default: Schema.Json,
  env: Schema.NullOr(Schema.String),
  control: SettingControl,
})
export type CatalogSetting = typeof CatalogSetting.Type

const CatalogOperation = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  description: Schema.String,
  destructive: Schema.Boolean,
  readOnly: Schema.Boolean,
  commands: Schema.Array(Schema.String),
})
type CatalogOperation = typeof CatalogOperation.Type

export const CatalogPlugin = Schema.Struct({
  id: Schema.String,
  description: Schema.String,
  version: Schema.NullOr(Schema.String),
  enabledByDefault: Schema.Boolean,
  permissions: Schema.Array(Schema.String),
  operations: Schema.Array(CatalogOperation),
  settings: Schema.Array(CatalogSetting),
})
export type CatalogPlugin = typeof CatalogPlugin.Type

/** A built-in user profile the builder starts from: the switches it flips against the defaults. */
const CatalogPreset = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  enables: Schema.Array(Schema.String),
  disables: Schema.Array(Schema.String),
})
type CatalogPreset = typeof CatalogPreset.Type

/** `catalog.json` (built into `docs/site/src/generated/`): every built-in as the real `notre` serves it. The catalog pages and the builder read it. */
export const CatalogData = Schema.Struct({ plugins: Schema.Array(CatalogPlugin), presets: Schema.Array(CatalogPreset) })
export type CatalogData = typeof CatalogData.Type

/** A hand-written `docs/catalog/<id>.md`: the README it points to, its evidence, and the use-case prose. */
export interface CatalogEntry {
  readonly id: string
  readonly readme: string
  readonly screenshots: ReadonlyArray<string>
  readonly recordings: ReadonlyArray<string>
  /** Everything after the front matter: pitch, `## Use cases`, `## Key settings`. */
  readonly body: string
  /** `key → explanation` from the `## Key settings` list: the builder shows these settings first, with this text. */
  readonly keySettings: ReadonlyArray<readonly [string, string]>
  /** `recommended: yes`: the first run's Recommended plugins step offers it (marketplace-plan D11). */
  readonly recommended: boolean
}

export class CatalogInvalid extends Schema.TaggedError<CatalogInvalid>()('CatalogInvalid', { message: Schema.String, hint: Schema.String }) {}

const byString = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0)
const JsonObject = Schema.Record(Schema.String, Schema.Unknown)
const asObject = (value: unknown) => Option.getOrUndefined(Schema.decodeUnknownOption(JsonObject)(value))
const numberOrNull = (value: unknown) => (typeof value === 'number' ? value : null)

const controlOf = (jsonSchema: Schema.Json): SettingControl => {
  const schema = asObject(jsonSchema)
  if (schema === undefined) return { _tag: 'Json' }
  const values = schema['enum']
  if (Array.isArray(values) && values.every(value => typeof value === 'string')) return { _tag: 'Choice', choices: values.map(String) }
  const type = schema['type']
  if (type === 'boolean') return { _tag: 'Boolean' }
  if (type === 'integer' || type === 'number') {
    const exclusive = numberOrNull(schema['exclusiveMinimum'])
    const minimum = numberOrNull(schema['minimum']) ?? (exclusive === null ? null : type === 'integer' ? exclusive + 1 : exclusive)
    const maximum = numberOrNull(schema['maximum'])
    return { _tag: 'Number', integer: type === 'integer', minimum, maximum: maximum !== null && maximum >= Number.MAX_SAFE_INTEGER ? null : maximum }
  }
  if (type === 'string' && schema['pattern'] === undefined) return { _tag: 'Text' }
  return { _tag: 'Json' }
}

const catalogSetting = (setting: Setting): CatalogSetting => ({
  key: setting.key,
  path: setting.path,
  description: setting.description,
  scopes: setting.scopes,
  apply: setting.apply,
  secret: setting.secret,
  default: setting.hasDefault ? (setting.default ?? null) : null,
  env: setting.env,
  control: setting.secret ? { _tag: 'Json' } : controlOf(setting.jsonSchema),
})

const commandsByOperation = (commands: ReadonlyArray<Command>) => {
  const map = new Map<string, Array<string>>()
  const ordered = [...commands].sort((left, right) => Number(right.generated === true) - Number(left.generated === true) || byString(left.path, right.path))
  for (const command of ordered)
    for (const operation of command.target.operations ?? []) map.set(operation, [...(map.get(operation) ?? []), `notre ${command.path}`])
  return map
}

/** The catalog data from the two registries: one row per built-in, sorted, with its operations and settings. */
const data = (options: { readonly registry: Registry; readonly catalog: CatalogRegistry }): CatalogData => {
  const defaults = new Map(options.catalog.defaults.map(plugin => [plugin.id, plugin.status === 'enabled'] as const))
  const kinds = new Map(options.catalog.operations.map(operation => [operation.id, operation] as const))
  const tools = new Map(options.catalog.tools.tools.map(tool => [tool.operation, tool] as const))
  const commands = commandsByOperation(options.catalog.commands)
  const settings = new Map(options.registry.config.plugins.map(plugin => [plugin.id, plugin.settings] as const))
  const plugins = [...options.catalog.enabled]
    .sort((left, right) => byString(left.id, right.id))
    .map((plugin): CatalogPlugin => ({
      id: plugin.id,
      description: plugin.description,
      version: plugin.version,
      enabledByDefault: defaults.get(plugin.id) ?? false,
      permissions: [...plugin.permissions].sort(byString),
      operations: [...new Set(plugin.exposes)].sort(byString).map(id => {
        const tool = tools.get(id)
        return {
          id,
          kind: tool?.kind ?? kinds.get(id)?.kind ?? 'stream',
          description: tool?.description ?? kinds.get(id)?.description ?? '',
          destructive: tool?.destructive ?? false,
          readOnly: tool?.readOnly ?? tool?.kind === 'query',
          commands: (commands.get(id) ?? []).slice(0, 2),
        }
      }),
      settings: [...(settings.get(plugin.id) ?? [])].sort((left, right) => byString(left.key, right.key)).map(catalogSetting),
    }))
  const presets = [...options.catalog.profiles]
    .sort((left, right) => byString(left.name, right.name))
    .map(profile => ({
      name: profile.name,
      description: profile.description,
      enables: [...profile.enables].sort(byString),
      disables: [...profile.disables].sort(byString),
    }))
  return { plugins, presets }
}

const json = (catalog: CatalogData) => `${JSON.stringify(catalog, null, 2)}\n`

const listValue = (value: string) =>
  value
    .split(',')
    .map(item => item.trim())
    .filter(item => item !== '')

const frontMatterKeys = new Set(['readme', 'screenshots', 'recordings', 'recommended'])

/** `docs/catalog/<id>.md`: `---` front matter of `key: value` lines (lists comma-separated), then markdown. */
const parseEntry = (options: { readonly id: string; readonly text: string }): CatalogEntry | CatalogInvalid => {
  const file = `docs/catalog/${options.id}.md`
  const match = /^---\n([\s\S]*?)\n---\n/u.exec(options.text)
  if (match === null) return new CatalogInvalid({ message: `${file} has no front matter`, hint: 'Start it with ---, a readme: line and ---.' })
  const fields = new Map<string, string>()
  for (const line of (match[1] ?? '').split('\n')) {
    if (line.trim() === '') continue
    const separator = line.indexOf(':')
    const key = line.slice(0, separator).trim()
    if (separator === -1 || !frontMatterKeys.has(key))
      return new CatalogInvalid({ message: `${file}: unknown front matter line "${line}"`, hint: `Use only ${[...frontMatterKeys].join(', ')}.` })
    fields.set(key, line.slice(separator + 1).trim())
  }
  const recommended = fields.get('recommended')
  if (recommended !== undefined && recommended !== 'yes')
    return new CatalogInvalid({ message: `${file}: recommended is "${recommended}"`, hint: 'Write recommended: yes, or drop the line.' })
  const readme = fields.get('readme')
  if (readme === undefined || readme === '')
    return new CatalogInvalid({ message: `${file} names no readme`, hint: 'Add readme: <repository path of the README>.' })
  const body = options.text.slice(match[0].length).trim()
  const start = body.search(/^## Key settings$/mu)
  const section = start === -1 ? '' : (body.slice(start).split(/\n(?=## )/u)[0] ?? '')
  const keySettings = [...section.matchAll(/^\d+\.\s+`([^`]+)`:\s*(.+)$/gmu)].map(([, key = '', text = '']) => [key, text.trim()] as const)
  return {
    id: options.id,
    readme,
    screenshots: listValue(fields.get('screenshots') ?? ''),
    recordings: listValue(fields.get('recordings') ?? ''),
    body,
    keySettings,
    recommended: recommended === 'yes',
  }
}

/** Every built-in needs its entry; every entry needs a built-in, known keys, and files that exist. */
const validate = (options: {
  readonly catalog: CatalogData
  readonly entries: ReadonlyArray<CatalogEntry>
  readonly exists: (repositoryPath: string) => boolean
}): ReadonlyArray<string> => {
  const ids = new Set(options.catalog.plugins.map(plugin => plugin.id))
  const entries = new Map(options.entries.map(entry => [entry.id, entry] as const))
  const problems: Array<string> = []
  for (const plugin of options.catalog.plugins) {
    const entry = entries.get(plugin.id)
    if (entry === undefined) {
      problems.push(`built-in ${plugin.id} has no catalog page: write docs/catalog/${plugin.id}.md (readme, use cases, key settings)`)
      continue
    }
    const keys = new Set(plugin.settings.map(setting => setting.key))
    for (const [key] of entry.keySettings)
      if (!keys.has(key))
        problems.push(`docs/catalog/${plugin.id}.md: key setting ${key} is not a ${plugin.id} setting (notre config schema --plugin ${plugin.id})`)
    if (!/^## Use cases$/mu.test(entry.body)) problems.push(`docs/catalog/${plugin.id}.md has no "## Use cases" section`)
    for (const file of [entry.readme, ...entry.screenshots, ...entry.recordings])
      if (!options.exists(file)) problems.push(`docs/catalog/${plugin.id}.md names ${file}, which does not exist`)
  }
  for (const entry of options.entries)
    if (!ids.has(entry.id)) problems.push(`docs/catalog/${entry.id}.md describes no built-in: rename it to a built-in id or delete it`)
  return problems
}

const cell = (text: string) =>
  text
    .replace(/\|/gu, '\\|')
    .replace(/\s*\n\s*/gu, ' ')
    .trim()
const code = (text: string) => `\`${text.replace(/`/gu, "'")}\``

const fenceFor = (text: string) => '`'.repeat(Math.max(3, ...[...text.matchAll(/`+/gu)].map(([run]) => run.length + 1)))

const defaultValue = (setting: CatalogSetting) => (setting.default === null ? '' : code(JSON.stringify(setting.default)))

/** One catalog page: facts, the hand-written use cases, evidence, operations and settings. Front matter is added by the site. */
const page = (options: { readonly plugin: CatalogPlugin; readonly entry: CatalogEntry; readonly recordings: ReadonlyArray<readonly [string, string]> }) => {
  const plugin = options.plugin
  const enable = plugin.enabledByDefault
    ? `on by default · turn off: ${code(`notre config set ${plugin.id}.enabled false`)}`
    : `off by default · turn on: ${code(`notre config set ${plugin.id}.enabled true`)}`
  const lines = [
    `<!-- Generated by \`pnpm run docs:build\` from docs/catalog/${plugin.id}.md and the registry catalog. -->`,
    '',
    `> ${cell(plugin.description)}`,
    '',
    '| | |',
    '| --- | --- |',
    `| Default | ${enable} |`,
    `| Operations | ${plugin.operations.length} (${plugin.operations.filter(operation => operation.destructive).length} destructive) |`,
    `| Settings | ${plugin.settings.length} |`,
    `| Grants | ${plugin.permissions.length === 0 ? 'none' : plugin.permissions.map(code).join(' ')} |`,
    `| Source | [${options.entry.readme}](../../${options.entry.readme}) |`,
    '',
    options.entry.body,
  ]
  if (options.entry.screenshots.length > 0)
    lines.push(
      '',
      '## Screenshots',
      '',
      '<div class="notre-shots">',
      ...options.entry.screenshots.map(file => {
        const name = file.split('/').at(-1) ?? file
        // Relative to docs/catalog/<id>.md: the site copies the image and rewrites the path.
        return `<figure class="${name.includes('phone') ? 'phone' : 'desktop'}"><a href="../../${file}"><img src="../../${file}" alt="${name}" loading="lazy"></a><figcaption>${name}</figcaption></figure>`
      }),
      '</div>',
    )
  if (options.recordings.length > 0) {
    lines.push('', '## CLI recordings')
    for (const [file, text] of options.recordings) {
      const fence = fenceFor(text)
      lines.push('', `${fence}ansi frame="terminal" title="${file.split('/').at(-1) ?? file}"`, text.trimEnd(), fence)
    }
  }
  if (plugin.operations.length > 0)
    lines.push(
      '',
      '## Operations',
      '',
      'Each one is an agent tool, an MCP tool, a `notre` command and a web palette action ([reference](/reference/operations/)).',
      '',
      '| Operation | Kind | Command | What |',
      '| --------- | ---- | ------- | ---- |',
      ...plugin.operations.map(
        operation =>
          `| ${code(operation.id)}${operation.destructive ? ' **destructive**' : ''} | ${operation.kind} | ${operation.commands.map(code).join(' ')} | ${cell(operation.description)} |`,
      ),
    )
  if (plugin.settings.length > 0)
    lines.push(
      '',
      '## Settings',
      '',
      `Set with ${code(`notre config set <key> <value>`)}, or pick them in the [profile builder](/builder/).`,
      '',
      '| Key | Default | Scopes | Applies | What |',
      '| --- | ------- | ------ | ------- | ---- |',
      ...plugin.settings.map(
        setting =>
          `| ${code(setting.key)}${setting.secret ? ' (secret ref)' : ''} | ${defaultValue(setting)} | ${setting.scopes.join(', ')} | ${setting.apply} | ${cell(setting.description)} |`,
      ),
    )
  return `${lines.join('\n')}\n`
}

/** The catalog's front page: every built-in in one table, on/off by default, with its one-line pitch. */
const indexPage = (options: { readonly catalog: CatalogData; readonly entries: ReadonlyMap<string, CatalogEntry> }) => {
  const plugins = options.catalog.plugins
  const on = plugins.filter(plugin => plugin.enabledByDefault).length
  const pitch = (id: string) => (options.entries.get(id)?.body.split('\n\n')[0] ?? '').replace(/\n/gu, ' ')
  return `${[
    '<!-- Generated by `pnpm run docs:build` from docs/catalog/*.md and the registry catalog. -->',
    '',
    `notrecode ships ${plugins.length} built-in plugins: ${on} are on in a fresh installation, ${plugins.length - on} wait until you turn them on. Each page says what the plugin is for, shows it working (screenshots, recorded CLI sessions), and lists its operations and settings.`,
    '',
    'Pick plugins and settings in the [profile builder](/builder/) to get the exact `notre config import` string or profile file for your setup.',
    '',
    '| Plugin | Default | What it is for | Ops | Settings |',
    '| ------ | ------- | -------------- | --- | -------- |',
    ...plugins.map(
      plugin =>
        `| [${plugin.id}](/catalog/${plugin.id}/) | ${plugin.enabledByDefault ? 'on' : 'off'} | ${cell(pitch(plugin.id))} | ${plugin.operations.length} | ${plugin.settings.length} |`,
    ),
  ].join('\n')}\n`
}

export const Catalog = { data, json, parseEntry, validate, page, indexPage }
