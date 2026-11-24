import { type CatalogFeature, curatedAt, type ProjectId } from './catalog.ts'
import type { Cell, Evidence, FeatureMap, FeatureRow, FeatureStatus, ProjectColumn, Signal, Source } from './contracts.ts'
import { type Detection, Extractors } from './extract.ts'
import type { CuratedOverride } from './options.ts'
import type { Snapshot } from './store.ts'

const signalEvidence = (signal: Signal): Evidence => ({ text: `${signal.kind}: ${signal.text.slice(0, 80)}`, link: signal.location })

const isProjectId = (value: string, feature: CatalogFeature): value is ProjectId => Object.hasOwn(feature.curated, value)

/** Curated statuses win; the extractors add evidence and flag the case a human should re-check. */
export const buildCell = (input: {
  readonly curated: readonly [FeatureStatus, string] | undefined
  readonly detection: Detection | undefined
  readonly subject: string
}): Cell => {
  const detection = input.detection
  const found = detection?.signals.map(signalEvidence) ?? []
  if (input.curated === undefined) {
    if (detection === undefined || detection.status === 'no') return { status: 'unknown', origin: 'extracted', evidence: [], review: null }
    return { status: detection.status, origin: 'extracted', evidence: found, review: null }
  }
  const [status, text] = input.curated
  const agrees = detection !== undefined && (status === 'no' ? detection.status === 'no' : detection.status !== 'no')
  // Only the actionable direction is flagged: extractors are coarse, so “not seen” proves nothing, but a strong match
  // against a curated no/unknown usually means the project shipped it since the baseline was checked.
  const review =
    (status === 'no' || status === 'unknown') && detection?.status === 'yes'
      ? `extractors now see ${input.subject} for this feature: ${detection.signals.map(signal => `${signal.text.slice(0, 60)} (${signal.location})`).join('; ')}`
      : null
  return { status, origin: agrees ? 'both' : 'curated', evidence: [{ text }, ...found.slice(0, 2)], review }
}

const operationDetection = (feature: CatalogFeature, operationIds: ReadonlyArray<string>): Detection | undefined => {
  const hints = feature.operations ?? []
  if (hints.length === 0) return undefined
  const present = hints.filter(hint => operationIds.some(id => (hint.endsWith('.') ? id.startsWith(hint) : id === hint)))
  const signals = present.map((hint): Signal => ({ kind: 'operation', text: hint, location: 'registry' }))
  return { status: present.length === 0 ? 'no' : present.length === hints.length ? 'yes' : 'partial', signals }
}

/** The registry is the stronger proof for `ours`; READMEs fill in features no operation names. */
const oursDetection = (feature: CatalogFeature, operations: Detection | undefined, readme: Detection | undefined): Detection | undefined => {
  if (operations !== undefined && operations.status !== 'no') return operations
  if (readme !== undefined && readme.status !== 'no') return readme
  return operations ?? readme
}

export interface FeatureMapInput {
  readonly catalog: ReadonlyArray<CatalogFeature>
  readonly sources: ReadonlyArray<Source>
  readonly snapshots: ReadonlyArray<Snapshot>
  readonly operationIds: ReadonlyArray<string>
  /** Signals from maocode's own plugin/package READMEs and directory names. */
  readonly oursSignals: ReadonlyArray<Signal>
  readonly overrides: ReadonlyArray<CuratedOverride>
  readonly at: number
  readonly scanId: string | null
}

export const buildFeatureMap = (input: FeatureMapInput): FeatureMap => {
  const latest = new Map(input.snapshots.map(snapshot => [snapshot.sourceId, snapshot]))
  const detections = new Map(
    input.sources.flatMap(source => {
      const snapshot = latest.get(source.id)
      return snapshot === undefined ? [] : [[source.id, Extractors.detect(input.catalog, snapshot.signals)] as const]
    }),
  )
  const oursReadme = Extractors.detect(input.catalog, input.oursSignals)
  const override = (feature: string, project: string): readonly [FeatureStatus, string] | undefined => {
    const found = input.overrides.findLast(entry => entry.feature === feature && entry.project === project)
    return found === undefined ? undefined : [found.status, found.evidence]
  }
  const curatedFor = (feature: CatalogFeature, project: string) =>
    override(feature.id, project) ?? (isProjectId(project, feature) ? feature.curated[project] : undefined)

  const rows = input.catalog.map((feature): FeatureRow => ({
    id: feature.id,
    group: feature.group,
    name: feature.name,
    priority: feature.priority,
    ours: buildCell({
      curated: curatedFor(feature, 'maocode'),
      detection: oursDetection(feature, operationDetection(feature, input.operationIds), oursReadme.get(feature.id)),
      subject: 'maocode',
    }),
    cells: Object.fromEntries(
      input.sources.map(source => [
        source.id,
        buildCell({ curated: curatedFor(feature, source.id), detection: detections.get(source.id)?.get(feature.id), subject: source.name }),
      ]),
    ),
  }))
  const projects = input.sources.map((source): ProjectColumn => ({
    id: source.id,
    name: source.name,
    cohort: source.cohort ?? null,
    head: latest.get(source.id)?.head ?? null,
    scannedAt: latest.get(source.id)?.at ?? null,
  }))
  return { at: input.at, scanId: input.scanId, curatedAt, projects, rows }
}
