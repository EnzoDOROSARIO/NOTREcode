import { Schema } from 'effect'
import type { CatalogData, CatalogEntry, CatalogPlugin } from './catalog.ts'

/**
 * One catalog projection: the built-ins as the real `notre` serves them (registry-derived), merged with the hand-written
 * prose and proof references of `docs/catalog/<id>.md` and, when a plugin ships one, `plugins/<id>/features.json`.
 * `docs/`'s own modules are the generator; the shipping packages consume the generated JSON through this shape only,
 * so nothing at runtime depends on Astro or on this file.
 *
 * Bumping `version` means a consumer that decodes the old shape must be updated in the same change.
 */
const CatalogProjectionVersion = 1

/** Where a fact came from: the media kinds, the guidance kinds and the record kinds all name their own source. */
const MediaSource = Schema.Literals(['catalog-page', 'features-json'])
export type MediaSource = typeof MediaSource.Type

/**
 * The kinds of proof a `features.json` may cite. `scene`, `system`, `unit` and `periodic` are references to a test or a
 * check (metadata, never code to run); `cli` is a recorded terminal session, `screenshot` a desktop/phone image pair;
 * `debt` names an entry of `plans/17-verification-debt.md` instead of proof.
 */
const ProofKind = Schema.Literals(['scene', 'system', 'unit', 'cli', 'screenshot', 'periodic', 'debt'])
type ProofKind = typeof ProofKind.Type

/** What an installed third-party plugin's manifest may still be missing; every field here says what it means. */
const MissingMetadata = Schema.Literals(['catalog-page', 'features-json', 'description', 'version', 'operations', 'settings', 'features', 'evidence'])
type MissingMetadata = typeof MissingMetadata.Type

/**
 * One entry of the media inventory: a repository path some page or feature names, safe to serve as-is (relative, no
 * traversal, no backslash) and present on disk, with the byte size the generator measured and who named it.
 */
const CatalogMedia = Schema.Struct({
  path: Schema.String,
  kind: Schema.Literals(['screenshot', 'recording']),
  bytes: Schema.Number,
  namedBy: Schema.Array(Schema.String),
})
type CatalogMedia = typeof CatalogMedia.Type

/** A screenshot is a desktop/phone pair: a half pair is reported, never silently rendered as a complete one. */
const CatalogScreenshot = Schema.Struct({
  desktop: Schema.String,
  phone: Schema.NullOr(Schema.String),
  namedBy: Schema.Array(MediaSource),
})
type CatalogScreenshot = typeof CatalogScreenshot.Type

/**
 * One recorded CLI session. `ansi` marks output with terminal colour, which a renderer shows as sanitized text; `json`
 * marks a session recorded as JSON instead, which a renderer shows as formatted text, never replayed as a program.
 */
const CatalogRecording = Schema.Struct({ file: Schema.String, ansi: Schema.Boolean, json: Schema.Boolean })
type CatalogRecording = typeof CatalogRecording.Type

/** Proof a feature cites: the file (or the debt id) and, for a test, the test name it points at. */
const CatalogProof = Schema.Struct({
  kind: ProofKind,
  file: Schema.NullOr(Schema.String),
  test: Schema.NullOr(Schema.String),
  debt: Schema.NullOr(Schema.String),
  recording: Schema.NullOr(Schema.String),
})
type CatalogProof = typeof CatalogProof.Type

/** One feature as its `features.json` declares it: the user-facing line, its channels, what it belongs to, its proof. */
const CatalogFeature = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  summary: Schema.String,
  surfaces: Schema.Array(Schema.String),
  operations: Schema.Array(Schema.String),
  settings: Schema.Array(Schema.String),
  requirements: Schema.Struct({
    /** Grants the plugin's manifest declares: the only permission list a viewer may trust. */
    permissions: Schema.Array(Schema.String),
    /** What a person needs before the feature works (a CLI, an account, a key); unknown when empty. */
    programs: Schema.Array(Schema.String),
    accounts: Schema.Array(Schema.String),
    keys: Schema.Array(Schema.String),
  }),
  proof: Schema.Array(CatalogProof),
  missing: Schema.Array(MissingMetadata),
})
type CatalogFeature = typeof CatalogFeature.Type

/**
 * One projection entry: the built-in itself plus what its pages say. `description` and `pitch` are `null` when nothing
 * known describes it (a third-party manifest without a catalog page), never an empty string pretending to be one.
 */
const CatalogProjectionEntry = Schema.Struct({
  id: Schema.String,
  source: Schema.Literal('builtin'),
  description: Schema.NullOr(Schema.String),
  pitch: Schema.NullOr(Schema.String),
  readme: Schema.NullOr(Schema.String),
  version: Schema.NullOr(Schema.String),
  enabledByDefault: Schema.Boolean,
  permissions: Schema.Array(Schema.String),
  operations: Schema.Array(Schema.String),
  settings: Schema.Array(Schema.String),
  /** `key → explanation` from the page's `## Key settings`, in the page's order. */
  keySettings: Schema.Array(Schema.Struct({ key: Schema.String, text: Schema.String })),
  /** The use-case lines of `## Use cases`, numbered as the page numbers them. */
  useCases: Schema.Array(Schema.String),
  screenshots: Schema.Array(CatalogScreenshot),
  recordings: Schema.Array(CatalogRecording),
  features: Schema.Array(CatalogFeature),
  /** `declared` when a `features.json` exists, `page-only` when only the page speaks for the plugin, `none` when neither. */
  featuresSource: Schema.Literals(['declared', 'page-only', 'none']),
  missing: Schema.Array(MissingMetadata),
})
type CatalogProjectionEntry = typeof CatalogProjectionEntry.Type

/**
 * The generated manifest (`docs/site/src/generated/catalog-projection.json`, a static export for any renderer), decoded
 * with excess properties refused: a consumer in `packages/` or `plugins/` reads this shape through these schemas, so
 * nothing at runtime depends on `docs/`. Sorted by id, media by path, proof in the order its feature listed it: the same
 * inputs write the same bytes.
 */
export const CatalogProjection = Schema.Struct({
  version: Schema.Literal(CatalogProjectionVersion),
  entries: Schema.Array(CatalogProjectionEntry),
  media: Schema.Array(CatalogMedia),
})
export type CatalogProjection = typeof CatalogProjection.Type

/** One proof entry as `features.json` holds it, before the projection flattens it into `CatalogProof`. */
export const FeatureProof = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('scene'), file: Schema.String, test: Schema.String }),
  Schema.Struct({ kind: Schema.Literal('system'), file: Schema.String, test: Schema.String }),
  Schema.Struct({ kind: Schema.Literal('unit'), file: Schema.String, test: Schema.String }),
  Schema.Struct({ kind: Schema.Literal('periodic'), check: Schema.String }),
  Schema.Struct({ kind: Schema.Literal('cli'), recording: Schema.String }),
  Schema.Struct({ kind: Schema.Literal('screenshot'), desktop: Schema.String, phone: Schema.optionalKey(Schema.String) }),
  Schema.Struct({ kind: Schema.Literal('debt'), id: Schema.String }),
])

/** A feature declaration as `features.json` holds it, with its proof entries kept in their declared order. */
export interface FeatureInput {
  readonly id: string
  readonly title: string
  readonly summary: string
  readonly surfaces: ReadonlyArray<string>
  readonly operations: ReadonlyArray<string>
  readonly settings: ReadonlyArray<string>
  readonly proof: ReadonlyArray<ProofInput>
}

type ProofInput = typeof FeatureProof.Type

const byString = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0)

/**
 * A repository path a projection may name: relative, forward slashes, no traversal, no absolute or home path, no NUL or
 * scheme. A media path is copied byte-for-byte into a public export, so anything else is refused, not cleaned.
 */
export class UnsafePath {
  /** Why `file` is not a repository path, or `undefined` when it is one. */
  static problem(file: string): string | undefined {
    if (file.includes('\0')) return 'contains a NUL byte'
    if (/^[a-z][a-z0-9+.-]*:/iu.test(file)) return 'is a URL or an absolute path, not a repository path'
    if (file.startsWith('/') || file.startsWith('\\')) return 'is absolute'
    if (file.includes('\\')) return 'uses a backslash; repository paths use forward slashes'
    if (!/^[A-Za-z0-9._/-]+$/u.test(file)) return 'contains a character that is not allowed in a repository path'
    if (file.split('/').some(segment => segment === '' || segment === '.' || segment === '..')) return 'contains an empty, "." or ".." segment'
    return undefined
  }
}

/** Two space-separated lines: `## Use cases` numbered items and the prose before them. */
const useCasesOf = (body: string) => {
  const start = body.search(/^## Use cases$/mu)
  if (start === -1) return []
  const section = body.slice(start).split(/\n(?=## )/u)[0] ?? ''
  return [...section.matchAll(/^\d+\.\s+(.+)$/gmu)].map(([, text = '']) => text.trim())
}

const pitchOf = (body: string) => {
  const first = (body.split('\n\n')[0] ?? '').replace(/\n/gu, ' ').trim()
  return first === '' ? null : first
}

/** Pair the screenshots the way the evidence declares them: a screenshot is a desktop file, and a phone file next to it. */
const pairScreenshots = (files: ReadonlyArray<string>, namedBy: MediaSource): ReadonlyArray<CatalogScreenshot> => {
  const desktop: Array<string> = []
  const phone: Array<string> = []
  for (const file of [...files].sort(byString)) (/phone/iu.test(file) ? phone : desktop).push(file)
  const used = new Set<string>()
  const pairs = desktop.map(file => {
    const suffix = siblingName(file)
    const sibling = suffix === null ? undefined : phone.find(candidate => !used.has(candidate) && siblingName(candidate) === suffix)
    if (sibling !== undefined) used.add(sibling)
    return { desktop: file, phone: sibling ?? null, namedBy: [namedBy] }
  })
  // A phone capture with no desktop beside it still shows something: keep it, flagged as an incomplete pair.
  const orphans = phone.filter(file => !used.has(file)).map(file => ({ desktop: file, phone: null, namedBy: [namedBy] }))
  return [...pairs, ...orphans]
}

const baseName = (file: string) => (file.split('/').at(-1) ?? file).replace(/\.png$/u, '')

/** `backlog-desktop-01-board.png` and `backlog-phone-01-board.png` share `01-board`: the part after `-desktop-` / `-phone-`. */
const siblingName = (file: string) => /-(?:desktop|phone)-(.*)$/u.exec(baseName(file))?.[1] ?? null

/** `screenshots` in the page front matter and `screenshot` proofs in a feature declaration, merged per path. */
const mergeScreenshots = (groups: ReadonlyArray<{ readonly files: ReadonlyArray<string>; readonly namedBy: MediaSource }>) => {
  const merged = new Map<string, CatalogScreenshot>()
  for (const group of groups)
    for (const pair of pairScreenshots(group.files, group.namedBy)) {
      const known = merged.get(pair.desktop)
      const namedBy: Array<MediaSource> = [...new Set([...(known?.namedBy ?? []), ...pair.namedBy])].sort(byString)
      merged.set(pair.desktop, { desktop: pair.desktop, phone: pair.phone ?? known?.phone ?? null, namedBy })
    }
  return [...merged.values()].sort((left, right) => byString(left.desktop, right.desktop))
}

/** What a catalog page and a feature declaration say, read the one way every catalog output reads them (`marketplace-data.ts`). */
export const PagePieces = { pitchOf, useCasesOf, mergeScreenshots }

/** The sources of a projection, and how it reaches the disk. Unknown ids, paths and citations are findings, never a throw. */
interface ProjectionSources {
  readonly catalog: CatalogData
  readonly entries: ReadonlyArray<CatalogEntry>
  /** Every plugin folder the registry knows, pages or not: an id outside it names no built-in. */
  readonly registry: ReadonlySet<string>
  /** `plugins/<id>/features.json` content per plugin id; absent for the plugins that ship none. */
  readonly features: ReadonlyMap<string, ReadonlyArray<FeatureInput>>
  /** Does this repository path exist? A named file that does not is a finding, never a silently dropped reference. */
  readonly exists: (repositoryPath: string) => boolean
}

export interface ProjectionInput extends ProjectionSources {
  /** Size in bytes of an existing repository path, for the media inventory. */
  readonly size: (repositoryPath: string) => number
}

/** Every repository path an entry and its features name, with the source that named it: the media inventory input. */
export class Media {
  /** The repository paths one proof entry names: none for a periodic check or a debt id, which name no artifact. */
  static proofFiles(proof: ProofInput): ReadonlyArray<string> {
    switch (proof.kind) {
      case 'scene':
      case 'system':
      case 'unit':
        return [proof.file]
      case 'cli':
        return [proof.recording]
      case 'screenshot':
        return proof.phone === undefined ? [proof.desktop] : [proof.desktop, proof.phone]
      case 'periodic':
      case 'debt':
        return []
    }
  }
}

export class MediaReferences {
  static all(input: {
    readonly entries: ReadonlyArray<CatalogEntry>
    readonly features: ReadonlyMap<string, ReadonlyArray<FeatureInput>>
  }): ReadonlyArray<{ readonly file: string; readonly kind: 'screenshot' | 'recording'; readonly namedBy: ReadonlyArray<MediaSource> }> {
    const references = new Map<string, { file: string; kind: 'screenshot' | 'recording'; namedBy: Set<MediaSource> }>()
    const add = (file: string, kind: 'screenshot' | 'recording', namedBy: MediaSource) => {
      const known = references.get(file)
      if (known === undefined) return references.set(file, { file, kind, namedBy: new Set([namedBy]) })
      known.namedBy.add(namedBy)
    }
    for (const entry of input.entries) {
      for (const file of entry.screenshots) add(file, 'screenshot', 'catalog-page')
      for (const file of entry.recordings) add(file, 'recording', 'catalog-page')
    }
    for (const features of input.features.values())
      for (const feature of features)
        for (const proof of feature.proof)
          if (proof.kind === 'screenshot') {
            add(proof.desktop, 'screenshot', 'features-json')
            if (proof.phone !== undefined) add(proof.phone, 'screenshot', 'features-json')
          } else if (proof.kind === 'cli') add(proof.recording, 'recording', 'features-json')
    return [...references.values()]
      .map(reference => ({ file: reference.file, kind: reference.kind, namedBy: [...reference.namedBy].sort(byString) }))
      .sort((left, right) => byString(left.file, right.file))
  }
}

/**
 * What the projection refuses, each a finding with its fix:
 *
 * 1. `broken` — an unknown plugin id, a media path that escapes the repository, a named file that does not exist, two
 *    features with the same id: always a failure.
 * 2. `citation` — a feature naming an operation or setting its own plugin does not expose. Advisory here, because a
 *    feature may legitimately name another enabled plugin's operation; `node --run features:check` owns the exact
 *    reference rules for `features.json`, and the projection never drops a feature over one.
 */
export class ProjectionProblems {
  /** Every finding, in file order; empty means the projection may be written. */
  static all(input: ProjectionSources): ReadonlyArray<{ readonly kind: 'broken' | 'citation'; readonly message: string }> {
    const problems: Array<{ kind: 'broken' | 'citation'; message: string }> = []
    const broken = (message: string) => problems.push({ kind: 'broken', message })
    const citation = (message: string) => problems.push({ kind: 'citation', message })
    const plugins = new Map(input.catalog.plugins.map(plugin => [plugin.id, plugin] as const))
    for (const entry of input.entries)
      if (!input.registry.has(entry.id)) broken(`docs/catalog/${entry.id}.md describes no built-in: rename it to a built-in id or delete it`)
    for (const [id, features] of input.features) {
      // A plugin folder may hold a package the registry does not load as a built-in (`observability` is a library): its
      // feature list then feeds no page, which `node --run features:check` already reports. The projection skips it.
      if (!input.registry.has(id)) continue
      const plugin = plugins.get(id)
      // Every built-in has a page, so this only happens for a page-less built-in the catalog data does not list.
      if (plugin === undefined) continue
      const seen = new Set<string>()
      const operations = new Set(plugin.operations.map(operation => operation.id))
      const settings = new Set(plugin.settings.map(setting => setting.key))
      for (const feature of features) {
        const where = `plugins/${id}/features.json: feature ${feature.id}`
        if (seen.has(feature.id)) broken(`${where} is declared twice: feature ids are unique per plugin`)
        seen.add(feature.id)
        if (!/^[a-z0-9][a-z0-9-]*$/u.test(feature.id)) broken(`${where}: a feature id is lower-case letters, digits or "-"`)
        for (const operation of feature.operations) if (!operations.has(operation)) citation(`${where} names ${operation}, which ${id} does not expose itself`)
        for (const setting of feature.settings) if (!settings.has(setting)) citation(`${where} names ${setting}, which is not a ${id} setting`)
        for (const proof of feature.proof) {
          for (const named of Media.proofFiles(proof)) {
            const problem = UnsafePath.problem(named)
            if (problem !== undefined) broken(`${where}: ${named} ${problem}`)
            else if (!input.exists(named)) broken(`${where} names ${named}, which does not exist`)
          }
          if (proof.kind === 'periodic' && !/^[a-z][a-z0-9:.-]*$/u.test(proof.check))
            broken(`${where} names the check "${proof.check}", which is not a check id`)
        }
      }
    }
    for (const reference of MediaReferences.all(input)) {
      const problem = UnsafePath.problem(reference.file)
      if (problem !== undefined) broken(`${reference.namedBy.join(' and ')} names ${reference.file}, which ${problem}`)
      else if (!input.exists(reference.file)) broken(`${reference.namedBy.join(' and ')} names ${reference.file}, which does not exist`)
    }
    for (const entry of input.entries) {
      const problem = UnsafePath.problem(entry.readme)
      if (problem !== undefined) broken(`docs/catalog/${entry.id}.md names ${entry.readme}, which ${problem}`)
      else if (!input.exists(entry.readme)) broken(`docs/catalog/${entry.id}.md names ${entry.readme}, which does not exist`)
    }
    return problems
  }
}

/** What a viewer should be told is unknown: every part of the card or detail its sources do not describe. */
const missingMetadata = (
  known: Readonly<Record<'catalogPage' | 'featuresJson' | 'description' | 'version' | 'operations' | 'settings' | 'evidence', boolean>>,
) => {
  const missing: Array<MissingMetadata> = []
  if (!known.catalogPage) missing.push('catalog-page')
  if (!known.featuresJson) missing.push('features-json', 'features')
  if (!known.description) missing.push('description')
  if (!known.version) missing.push('version')
  if (!known.operations) missing.push('operations')
  if (!known.settings) missing.push('settings')
  if (!known.evidence) missing.push('evidence')
  return missing
}

const proofOf = (proof: ProofInput): CatalogProof => {
  switch (proof.kind) {
    case 'scene':
    case 'system':
    case 'unit':
      return { kind: proof.kind, file: proof.file, test: proof.test, debt: null, recording: null }
    case 'cli':
      return { kind: 'cli', file: null, test: null, debt: null, recording: proof.recording }
    case 'screenshot':
      return { kind: 'screenshot', file: proof.desktop, test: null, debt: null, recording: null }
    case 'periodic':
      return { kind: 'periodic', file: null, test: proof.check, debt: null, recording: null }
    case 'debt':
      return { kind: 'debt', file: null, test: null, debt: proof.id, recording: null }
  }
}

const featureOf = (options: { readonly plugin: CatalogPlugin; readonly feature: FeatureInput }): CatalogFeature => {
  const { feature, plugin } = options
  const declarations = feature.proof.flatMap(proof => (proof.kind === 'debt' ? [] : [proof]))
  return {
    id: feature.id,
    title: feature.title,
    summary: feature.summary,
    surfaces: [...feature.surfaces],
    operations: [...feature.operations].sort(byString),
    settings: [...feature.settings].sort(byString),
    requirements: {
      // Only what the manifest declares; a feature never infers a grant from the code it happens to call.
      permissions: [...plugin.permissions].sort(byString),
      programs: [],
      accounts: [],
      keys: [],
    },
    proof: feature.proof.map(proofOf),
    missing: declarations.length === 0 ? ['evidence'] : [],
  }
}

/**
 * The projection itself: one entry per built-in, sorted by id, built from the registry catalog, the parsed pages and the
 * optional feature declarations. Problems (see `projectionProblems`) must be empty first; this function assumes it.
 */
export class Projection {
  static of(input: ProjectionInput): CatalogProjection {
    const pages = new Map(input.entries.map(entry => [entry.id, entry] as const))
    const entries = [...input.catalog.plugins]
      .sort((left, right) => byString(left.id, right.id))
      .map((plugin): CatalogProjectionEntry => {
        const entry = pages.get(plugin.id)
        const features = input.features.get(plugin.id) ?? []
        const declaredScreenshots = features.flatMap(feature =>
          feature.proof.flatMap(proof => (proof.kind === 'screenshot' ? [proof.desktop, ...(proof.phone === undefined ? [] : [proof.phone])] : [])),
        )
        const screenshots = mergeScreenshots([
          { files: entry?.screenshots ?? [], namedBy: 'catalog-page' },
          { files: declaredScreenshots, namedBy: 'features-json' },
        ])
        const recordings = [
          ...new Set([
            ...(entry?.recordings ?? []),
            ...features.flatMap(feature => feature.proof.flatMap(proof => (proof.kind === 'cli' ? [proof.recording] : []))),
          ]),
        ]
          .sort(byString)
          .map(file => ({ file, ansi: false, json: file.endsWith('.json') }))
        const missing = missingMetadata({
          catalogPage: entry !== undefined,
          featuresJson: features.length > 0,
          description: plugin.description.trim() !== '',
          version: plugin.version !== null,
          operations: plugin.operations.length > 0,
          settings: plugin.settings.length > 0,
          evidence: screenshots.length > 0 || recordings.length > 0,
        })
        return {
          id: plugin.id,
          source: 'builtin',
          description: plugin.description.trim() === '' ? null : plugin.description,
          pitch: entry === undefined ? null : pitchOf(entry.body),
          readme: entry?.readme ?? null,
          version: plugin.version,
          enabledByDefault: plugin.enabledByDefault,
          permissions: [...plugin.permissions].sort(byString),
          operations: plugin.operations.map(operation => operation.id),
          settings: plugin.settings.map(setting => setting.key),
          keySettings: (entry?.keySettings ?? []).map(([key, text]) => ({ key, text })),
          useCases: entry === undefined ? [] : useCasesOf(entry.body),
          screenshots,
          recordings,
          features: features.map(feature => featureOf({ plugin, feature })),
          featuresSource: features.length > 0 ? 'declared' : entry === undefined ? 'none' : 'page-only',
          missing,
        }
      })
    const media = MediaReferences.all(input)
      .filter(reference => input.exists(reference.file))
      .map(reference => ({ path: reference.file, kind: reference.kind, bytes: input.size(reference.file), namedBy: [...reference.namedBy] }))
    return { version: CatalogProjectionVersion, entries, media }
  }
}

/**
 * The Discover gallery page, rendered from the projection alone: one card per built-in with its pitch, what a viewer is
 * told is unknown, its feature count and its proof. The page proves the manifest is enough for a renderer that never
 * reads docs sources: an entry with no pitch says so instead of falling back to its description.
 */
export const galleryMarkdown = (projection: CatalogProjection) => {
  const cell = (text: string) =>
    text
      .replace(/\|/gu, '\\|')
      .replace(/\s*\n\s*/gu, ' ')
      .trim()
  const proof = (entry: CatalogProjectionEntry) => {
    const counts = new Map<string, number>()
    for (const feature of entry.features) for (const item of feature.proof) counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1)
    const listed = [...counts].sort(([left], [right]) => byString(left, right)).map(([kind, count]) => `${count} ${kind}`)
    if (entry.screenshots.length > 0) listed.push(`${entry.screenshots.length} screenshot`)
    if (entry.recordings.length > 0) listed.push(`${entry.recordings.length} recording`)
    return listed.length === 0 ? 'none recorded' : listed.join(', ')
  }
  const on = projection.entries.filter(entry => entry.enabledByDefault).length
  return `${[
    '<!-- Generated by `pnpm run docs:build` from docs/src/generated/catalog-projection.json: never edit this page. -->',
    '',
    `Discover reads one projection of the catalog (version ${projection.version}): ${projection.entries.length} built-ins, ${on} on in a fresh installation, each with the pitch, use cases and proof its own page, features and screenshots hold.`,
    '',
    '| Plugin | What it is for | Default | Features | Proof | Unknown |',
    '| ------ | -------------- | ------- | -------- | ----- | ------- |',
    ...projection.entries.map(
      entry =>
        `| [${entry.id}](/catalog/${entry.id}/) | ${cell(entry.pitch ?? '_no pitch yet_')} | ${entry.enabledByDefault ? 'on' : 'off'} | ${entry.features.length} | ${cell(proof(entry))} | ${entry.missing.length === 0 ? '—' : cell(entry.missing.join(', '))} |`,
    ),
  ].join('\n')}\n`
}
