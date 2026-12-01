import { defineCliCommand, failure, Output, render } from '@maocode/cli-plugin'
import { presentation } from '@maocode/cli-plugin/presentation'
import { Config, Effect, FileSystem, Option, Path, Schema, Terminal } from 'effect'
import { embeddedCatalog } from './embedded-catalog.ts'

/**
 * `mao plugins discover`: the catalog projection the web Discover panel and the setup app read
 * (`packages/discover-ui/src/catalog.ts`, `docs/src/catalog-projection.ts`), joined with this installation's own switch
 * for each built-in. Two reads and no runtime boot — the projection file and `<home>/config.json` — so a search costs
 * one file read and never loads a plugin (`plans/work/discover.v2026-11-27.md`, chunk H). The command declares
 * `boot: 'none'` for the same reason: nothing here calls an operation.
 *
 * The catalog is a build product, not a shipped table: `apps/cli/build.ts` embeds the projection
 * `node --run docs:build` writes (`embedded-catalog.ts`), so an installed `mao` answers this with no checkout beside it,
 * and `--catalog <file>` reads another build's. A source run reads the projection in this checkout; a checkout with no
 * projection is a refusal that names that command, never an empty list that reads like “no plugin exists”.
 */

/** One key setting as the projection carries it: the switch and the sentence its catalog page wrote for it. */
const KeySetting = Schema.Struct({ key: Schema.String, text: Schema.String })

/** One feature a plugin declares (`plugins/<id>/features.json`), with what it needs and what it is still missing. */
const Feature = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  summary: Schema.String,
  surfaces: Schema.Array(Schema.String),
  missing: Schema.Array(Schema.String),
})

/** One built-in as the projection describes it, with only the fields this command reads. */
const ProjectionEntry = Schema.Struct({
  id: Schema.String,
  description: Schema.NullOr(Schema.String),
  pitch: Schema.NullOr(Schema.String),
  version: Schema.NullOr(Schema.String),
  enabledByDefault: Schema.Boolean,
  operations: Schema.Array(Schema.String),
  settings: Schema.Array(Schema.String),
  keySettings: Schema.Array(KeySetting),
  useCases: Schema.Array(Schema.String),
  features: Schema.Array(Feature),
  missing: Schema.Array(Schema.String),
})

/**
 * `catalog-projection.json`. The version is literal: a projection that bumped it is refused with the command that
 * rebuilds it, never half-read.
 */
const Projection = Schema.Struct({ version: Schema.Literal(1), entries: Schema.Array(ProjectionEntry) })

/** Only the switches this reads, so a config key this build does not know cannot hide the installation's own state. */
const Switches = Schema.Struct({
  plugins: Schema.optionalKey(
    Schema.Struct({
      builtin: Schema.optionalKey(Schema.Record(Schema.String, Schema.Struct({ enabled: Schema.optionalKey(Schema.Boolean) }))),
    }),
  ),
})

/** Whether a plugin is on here, and whether that is this installation's choice or the plugin's default. */
const State = Schema.Literals(['on', 'off'])

/** One row of the list: what a search reads, and what `--json` prints for it. */
const DiscoverRow = Schema.Struct({
  id: Schema.String,
  pitch: Schema.NullOr(Schema.String),
  description: Schema.NullOr(Schema.String),
  version: Schema.NullOr(Schema.String),
  state: State,
  /** This installation set the switch (`plugins.builtin.<id>.enabled`): the state is a choice, not the default. */
  chosen: Schema.Boolean,
  features: Schema.Array(Schema.String),
  missing: Schema.Array(Schema.String),
})
type DiscoverRow = typeof DiscoverRow.Type

/** One plugin's page: its features, the settings its catalog page explains, and the one command that comes next. */
const DiscoverDetail = Schema.Struct({
  id: Schema.String,
  pitch: Schema.NullOr(Schema.String),
  description: Schema.NullOr(Schema.String),
  version: Schema.NullOr(Schema.String),
  state: State,
  chosen: Schema.Boolean,
  features: Schema.Array(Schema.String),
  missing: Schema.Array(Schema.String),
  enabledByDefault: Schema.Boolean,
  useCases: Schema.Array(Schema.String),
  keySettings: Schema.Array(KeySetting),
  declaredFeatures: Schema.Array(Feature),
  operations: Schema.Array(Schema.String),
  settings: Schema.Array(Schema.String),
  next: Schema.Struct({ command: Schema.String, why: Schema.String }),
})
type DiscoverDetail = typeof DiscoverDetail.Type

/** `--json`, list form: the catalog it read, the query it answered, every row it kept. */
export const DiscoverListing = Schema.Struct({ catalog: Schema.String, query: Schema.String, entries: Schema.Array(DiscoverRow) })

/** `--json`, one-plugin form. */
export const DiscoverAnswer = Schema.Struct({ catalog: Schema.String, entry: DiscoverDetail })

const decodeProjection = Schema.decodeUnknownOption(Schema.fromJsonString(Projection))
const decodeSwitches = Schema.decodeUnknownOption(Schema.fromJsonString(Switches))

/**
 * The projection `node --run docs:build` writes in this checkout: the setup app copies the same file into its dist, and
 * the docs site is the only place a full catalog is ever produced, so nothing here guesses at one.
 */
const checkoutProjection = Effect.gen(function* () {
  const path = yield* Path.Path
  return path.resolve(yield* path.fromFileUrl(new URL('../../../../docs/site/src/generated/catalog-projection.json', import.meta.url)))
}).pipe(Effect.orElseSucceed(() => ''))

/** The installation home, resolved without booting a runtime: `MAOCODE_HOME`, else `$HOME/.maocode`. */
const installationHome = Effect.gen(function* () {
  const path = yield* Path.Path
  const read = (name: string) => Config.option(Config.String(name)).pipe(Effect.orElseSucceed(() => Option.none<string>()))
  const explicit = Option.getOrUndefined(yield* read('MAOCODE_HOME'))
  if (explicit !== undefined && explicit !== '') return path.resolve(explicit)
  const home = Option.getOrUndefined(yield* read('HOME'))
  return home === undefined || home === '' ? undefined : path.join(home, '.maocode')
})

/**
 * This installation's switches, from `<home>/config.json` and nothing else: one small file read, the same one
 * `mao --help` reads for its shortcuts. A missing or unreadable file means every plugin's own default, which is what a
 * fresh installation loads.
 */
const switchedOff = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const home = yield* installationHome
  const off = new Map<string, boolean>()
  if (home === undefined) return off
  const text = yield* fs.readFileString(path.join(home, 'config.json')).pipe(Effect.orElseSucceed(() => ''))
  if (text.trim() === '') return off
  const decoded = decodeSwitches(text)
  if (Option.isNone(decoded)) return off
  for (const [id, settings] of Object.entries(decoded.value.plugins?.builtin ?? {})) {
    const enabled = settings.enabled
    if (enabled !== undefined) off.set(id, enabled === false)
  }
  return off
})

/** One row from the projection and the installation's switch: an explicit `enabled` wins, then the plugin's default. */
const rowOf = (entry: typeof ProjectionEntry.Type, switches: ReadonlyMap<string, boolean>): DiscoverRow => {
  const off = switches.get(entry.id)
  return {
    id: entry.id,
    pitch: entry.pitch,
    description: entry.description,
    version: entry.version,
    state: (off ?? !entry.enabledByDefault) ? 'off' : 'on',
    chosen: off !== undefined,
    features: entry.features.map(feature => feature.id),
    missing: entry.missing,
  }
}

/** What a search compares: the name, the two descriptions, the tasks the page lists, and every feature's words. */
const haystack = (entry: typeof ProjectionEntry.Type) =>
  [
    entry.id,
    entry.description ?? '',
    entry.pitch ?? '',
    ...entry.useCases,
    ...entry.features.flatMap(feature => [feature.id, feature.title, feature.summary, ...feature.surfaces]),
    ...entry.keySettings.flatMap(setting => [setting.key, setting.text]),
  ]
    .join('\n')
    .toLowerCase()

/** Every entry whose text holds every word of the query, so `run review` narrows instead of widening the list. */
const matches = (entries: ReadonlyArray<typeof ProjectionEntry.Type>, query: string) => {
  const words = query
    .trim()
    .toLowerCase()
    .split(/\s+/u)
    .filter(word => word !== '')
  if (words.length === 0) return entries
  return entries.filter(entry => {
    const text = haystack(entry)
    return words.every(word => text.includes(word))
  })
}

/** The command a reader runs next: turn it on, or read what it holds. */
const nextOf = (entry: typeof ProjectionEntry.Type, state: DiscoverRow['state']) =>
  state === 'off'
    ? { command: `mao plugins enable ${entry.id}`, why: 'it is built in and this installation has it off' }
    : { command: `mao plugins info ${entry.id}`, why: 'it is on: its settings, requirements and onboarding steps' }

const detailOf = (entry: typeof ProjectionEntry.Type, switches: ReadonlyMap<string, boolean>): DiscoverDetail => {
  const row = rowOf(entry, switches)
  return {
    id: row.id,
    pitch: row.pitch,
    description: row.description,
    version: row.version,
    state: row.state,
    chosen: row.chosen,
    features: row.features,
    missing: row.missing,
    enabledByDefault: entry.enabledByDefault,
    useCases: entry.useCases,
    keySettings: entry.keySettings,
    declaredFeatures: entry.features,
    operations: entry.operations,
    settings: entry.settings,
    next: nextOf(entry, row.state),
  }
}

const glyph = (state: DiscoverRow['state']) => (state === 'on' ? '●' : '○')

/**
 * The row measure, padded and cut in the cells a terminal draws rather than in `string.length`, so a wide or joined
 * grapheme does not shift the column under it. `presentation.cellWidth` is the one measure the CLI package exposes; the
 * pad and the cut stay here because a package cannot depend on the app that owns the list renderer.
 */
const pad = (text: string, width: number): string => `${text}${' '.repeat(Math.max(1, width - presentation.cellWidth(text)))}`

const truncate = (text: string, width: number): string => {
  if (width <= 0) return ''
  if (presentation.cellWidth(text) <= width) return text
  let kept = ''
  let used = 0
  for (const { segment } of segmenter.segment(text)) {
    const cells = presentation.cellWidth(segment)
    if (used + cells > width - 1) break
    kept += segment
    used += cells
  }
  return `${kept}…`
}

const segmenter = new Intl.Segmenter()

/** The columns this row may use: the terminal's own, or 80 when nothing measured one (a pipe, a recorded run). */
const frame = Effect.gen(function* () {
  const terminal = yield* Terminal.Terminal
  const columns = yield* terminal.columns.pipe(Effect.orElseSucceed(() => 0))
  return columns > 0 ? columns : 80
})

/** Below this many columns a pitch reads worse than none, so it moves to its own line under the id. */
const pitchRoom = 24

/**
 * One row: the switch, the id, the state, then the pitch a reader chooses by, which is a display field and the only
 * thing on the line that yields — `mao plugins discover <id>` prints it whole.
 */
const rowLines = (row: DiscoverRow, idWidth: number, frame: number): ReadonlyArray<string> => {
  const head = `${glyph(row.state)} ${pad(row.id, idWidth)}${pad(row.state, 4)}`
  const pitch = row.pitch ?? row.description ?? '(no pitch in this catalog)'
  const room = frame - presentation.cellWidth(head)
  if (room >= pitchRoom) return [`${head}${truncate(pitch, room)}`]
  return [head.trimEnd(), `    ${truncate(pitch, frame - 4)}`]
}

const listing = (options: { readonly catalog: string; readonly query: string; readonly entries: ReadonlyArray<DiscoverRow> }) =>
  Effect.gen(function* () {
    const out = yield* Output
    yield* render(
      { catalog: options.catalog, query: options.query, entries: options.entries },
      Effect.gen(function* () {
        if (options.entries.length === 0) {
          if (options.query.trim() !== '') {
            yield* out.line(`no plugin matches ${JSON.stringify(options.query)}`)
            yield* out.status(`every plugin: mao plugins discover; one of them: mao plugins discover <id>; a plugin that is not built in: mao plugins add <id>`)
            return
          }
          yield* out.line('this catalog lists no plugin')
          return
        }
        const width = yield* frame
        const idWidth = Math.max(...options.entries.map(row => presentation.cellWidth(row.id))) + 2
        for (const row of options.entries) for (const line of rowLines(row, idWidth, width)) yield* out.line(line)
        const on = options.entries.filter(row => row.state === 'on').length
        yield* out.status(`${on} of ${options.entries.length} on; \`mao plugins discover <id>\` for its features, key settings and next command`)
      }),
    )
  })

const detail = (options: { readonly catalog: string; readonly entry: DiscoverDetail }) =>
  Effect.gen(function* () {
    const out = yield* Output
    yield* render(
      { catalog: options.catalog, entry: options.entry },
      Effect.gen(function* () {
        const entry = options.entry
        yield* out.line(`${glyph(entry.state)} ${entry.id}${entry.version === null ? '' : ` ${entry.version}`} · ${entry.state}`)
        if (entry.pitch !== null) yield* out.line(entry.pitch)
        if (entry.description !== null && entry.description !== entry.pitch) yield* out.line(entry.description)
        if (entry.declaredFeatures.length > 0) {
          yield* out.line(`features (${entry.declaredFeatures.length})`)
          const width = Math.max(...entry.declaredFeatures.map(feature => feature.id.length)) + 2
          for (const feature of entry.declaredFeatures)
            yield* out.line(
              `  ${pad(feature.id, width)}${feature.title}: ${feature.summary}${feature.missing.length === 0 ? '' : `  [unknown: ${feature.missing.join(', ')}]`}`,
            )
        }
        if (entry.keySettings.length > 0) {
          yield* out.line('key settings')
          const width = Math.max(...entry.keySettings.map(setting => setting.key.length)) + 2
          for (const setting of entry.keySettings) yield* out.line(`  ${pad(setting.key, width)}${setting.text}`)
        }
        if (entry.useCases.length > 0) {
          yield* out.line('use cases')
          for (const useCase of entry.useCases) yield* out.line(`  ${useCase}`)
        }
        if (entry.missing.length > 0) yield* out.line(`unknown   ${entry.missing.join(', ')}`)
        yield* out.line(`settings  ${entry.settings.length === 0 ? 'none' : `${entry.settings.length} (--json names them)`}`)
        yield* out.line(`next      ${entry.next.command}`)
        yield* out.status(entry.next.why)
      }),
    )
  })

/** Where a run reads its catalog: a path a person can open, or the copy a build embedded. */
interface CatalogSource {
  /** What the answer names: the file this run read, or `embedded` when the bundle carries its own copy. */
  readonly name: string
  /** The text, when it did not come from a file (`--catalog` and a source run read one). */
  readonly text: string | null
}

/**
 * The catalog this run reads, in order: `--catalog`, the projection the bundle embeds, and — only for a source run, which
 * is the one place a checkout exists — the file `node --run docs:build` wrote. A build that embedded none names the two
 * things an installed `mao` can actually do instead of a path under a checkout it does not have.
 */
const catalogOf = (options: { readonly catalog: string | undefined }) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    if (options.catalog !== undefined) return { name: path.resolve(options.catalog), text: null }
    if (embeddedCatalog === null) return { name: yield* checkoutProjection, text: null }
    if (embeddedCatalog.text === null)
      return yield* failure(
        'this build carries no catalog projection',
        'Pass one with `mao plugins discover <query> --catalog <file>` (a projection `node --run docs:build` wrote), or install a release: its bundle carries one.',
        'not_found',
      )
    return { name: 'embedded', text: embeddedCatalog.text }
  })
const readProjection = (source: CatalogSource) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const text =
      source.text ?? (yield* fs.readFileString(source.name).pipe(Effect.mapError(() => failure(`no catalog at ${source.name}`, catalogHint, 'not_found'))))
    const projection = decodeProjection(text)
    if (Option.isNone(projection))
      return yield* failure(
        source.text === null ? `the catalog at ${source.name} is not the shape this build reads` : 'the catalog this build embedded is not the shape it reads',
        source.text === null
          ? 'Rebuild it in the maocode checkout with `node --run docs:build`, or pass another build’s projection with --catalog <file>.'
          : 'This bundle was built against an older projection: install a newer release, or pass another build’s projection with --catalog <file>.',
        'invalid_value',
      )
    return projection.value
  })

const catalogHint =
  'Build one with `node --run docs:build` in the maocode checkout (it writes docs/site/src/generated/catalog-projection.json), then run this again, or point at another build with --catalog <file>.'

/**
 * `mao plugins discover [query]`: every built-in with its pitch and this installation's switch; a query filters by name,
 * task and feature text, and an id shows that plugin's page.
 */
const discover = (options: { readonly query: string | undefined; readonly catalog: string | undefined }) =>
  Effect.gen(function* () {
    const source = yield* catalogOf(options)
    const projection = yield* readProjection(source)
    const switches = yield* switchedOff
    const query = options.query?.trim() ?? ''
    const entry = query === '' ? undefined : projection.entries.find(each => each.id === query)
    if (entry !== undefined) return yield* detail({ catalog: source.name, entry: detailOf(entry, switches) })
    return yield* listing({ catalog: source.name, query, entries: matches(projection.entries, query).map(each => rowOf(each, switches)) })
  })

/**
 * Reading one projection file and this installation's `config.json` boots nothing: no kernel, no server and no plugin, so
 * `mao plugins discover` costs one file read however many plugins an installation has.
 */
export const discoverCommand = defineCliCommand({
  args: Schema.Struct({
    query: Schema.optionalKey(
      Schema.String.annotate({ description: 'An id (`mao plugins discover reviews`) or words to filter names, tasks and feature text.' }),
    ),
  }),
  flags: Schema.Struct({
    catalog: Schema.optionalKey(
      Schema.String.annotate({
        description: 'Read this catalog projection instead of the one this build carries (or, in a source run, the one `node --run docs:build` writes).',
      }),
    ),
  }),
  prepare: () => Effect.succeed({ boot: 'none' as const, value: undefined }),
  run: ({ args, flags }) => discover({ query: args.query, catalog: flags.catalog }),
})
