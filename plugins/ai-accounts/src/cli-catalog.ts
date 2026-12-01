import type { Kernel } from '@maocode/kernel'
import { Effect, Option, Schema } from 'effect'
import type { CliRunner } from './cli-runner.ts'
import type { AccountKind } from './contracts.ts'
import type { CliOutput, ProfileEnvironment } from './drivers.ts'

/**
 * The model catalog of one subscription CLI, read in one account profile's environment: which exact model ids that CLI
 * offers for that login, so a picker offers a (agent, model) pair the CLI can really run instead of a name it may refuse.
 *
 * Every read here is a machine read of the CLI's own catalog in its own profile: no prompt is sent, no turn is spent, no
 * file of the profile is opened and no token is touched. A CLI that documents no such channel gets no invented one: its
 * catalog is the exact ids the installation lists for that kind (`cli.<kind>.models`), labelled `configured` so nothing
 * calls them verified.
 */

/** A CLI account kind (`api` keys have no CLI, and so no catalog). */
export type CliKind = Exclude<AccountKind, 'api'>

/** What one profile's CLI offers: the exact ids, and how they were learned. */
export interface CatalogReading {
  readonly ids: ReadonlyArray<string>
  readonly state: 'discovered' | 'configured' | 'unavailable'
  /** One line a picker can show: what was read, or why nothing could be. Never a path, a token or a CLI's raw output. */
  readonly detail: string
}

/**
 * One bounded exchange that asks a CLI for its own catalog: the arguments, the control requests to write, the answer line
 * that ends the read, and the parse. A read that needs a second page to be honest reports it in its detail instead of
 * keeping the process open: the exchange is one page, so an idle CLI is never left waiting on stdin.
 */
interface CatalogSource {
  readonly args: ReadonlyArray<string>
  readonly stdin: ReadonlyArray<string>
  readonly done: (line: string) => boolean
  /** None when the answer is not the shape this source knows (an older CLI, a refused request). */
  readonly parse: (lines: ReadonlyArray<string>) => Option.Option<CatalogReading>
}

/** How many ids one page asks for: bounded so the read stays one short exchange with a large plan. */
const catalogPageLimit = 50

const catalogRequestId = 'maocode-models'

/**
 * Codex's app-server lists its own models: `model/list` takes a page limit and answers `data` (each entry's `id`, hidden
 * ones flagged) plus the cursor of a next page. This reads the first page and says so when more exist.
 */
const CodexModelList = Schema.Struct({
  /** The request this answers; the read names its own so an unrelated line never stands in for the catalog. */
  id: Schema.optionalKey(Schema.Union([Schema.String, Schema.Number])),
  result: Schema.Struct({
    data: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        hidden: Schema.optionalKey(Schema.Boolean),
      }),
    ),
    nextCursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
})
/** One answer line, decoded at the boundary: a line this schema does not know is not a catalog. */
const decodeCodexModelList = Schema.decodeUnknownOption(Schema.fromJsonString(CodexModelList))

const codexCatalog: CatalogSource = {
  args: ['app-server'],
  stdin: [
    JSON.stringify({ id: 1, method: 'initialize', params: { clientInfo: { name: 'maocode', version: '0.1.0' } } }),
    JSON.stringify({ id: catalogRequestId, method: 'model/list', params: { limit: catalogPageLimit } }),
  ],
  done: line => line.includes(`"id":"${catalogRequestId}"`),
  parse: lines => {
    for (let index = lines.length - 1; index >= 0; index--) {
      const line = lines[index]
      if (line === undefined || !line.includes(`"id":"${catalogRequestId}"`)) continue
      const decoded = decodeCodexModelList(line)
      if (Option.isNone(decoded))
        return Option.some({ ids: [], state: 'unavailable', detail: 'the CLI answered its model list in a shape this version does not know; update maocode' })
      // A hidden model is not one its own picker offers: showing it would advertise a route the CLI keeps for itself.
      const ids = dedupe(decoded.value.result.data.filter(model => model.hidden !== true).map(model => model.id))
      return Option.some({
        ids,
        state: ids.length === 0 ? 'unavailable' : 'discovered',
        detail:
          ids.length === 0
            ? 'the CLI listed no model for this profile'
            : decoded.value.result.nextCursor === null || decoded.value.result.nextCursor === undefined
              ? `${ids.length} model(s) from the CLI's own catalog`
              : `${ids.length} model(s) from the CLI's own catalog; it lists more than one page (${catalogPageLimit} read)`,
      })
    }
    return Option.none()
  },
}

/**
 * Why a kind has no catalog read. Claude Code, the Copilot SDK, OpenCode Go and Vibe document no non-interactive model
 * list this plugin can run without a sign-in prompt or a turn, so their catalog is what the installation lists, and each
 * id is checked by the person against that CLI's own picker.
 */
const catalogUnknown = {
  claude:
    'Claude Code documents no non-interactive model list: list the exact ids its own picker offers under cli.claude.models, and they show as configured, not discovered.',
  codex: 'Codex app-server lists its models; a profile whose app-server did not answer falls back to cli.codex.models.',
  opencode: 'OpenCode Go documents no model list outside its interactive picker: list the exact ids under cli.opencode.models, and they show as configured.',
  copilot:
    'The Copilot CLI documents no non-interactive model list: list the exact ids its own picker offers under cli.copilot.models, and they show as configured.',
  vibe: 'Vibe 3 documents no model list outside its session picker: list the exact ids under cli.vibe.models, and they show as configured.',
} satisfies Record<CliKind, string>

/** The machine read of one kind, when that CLI documents one; the other kinds only ever answer from `configured`. */
const catalogSourceOf = (kind: CliKind): CatalogSource | undefined => (kind === 'codex' ? codexCatalog : undefined)

const dedupe = (ids: ReadonlyArray<string>): ReadonlyArray<string> => [...new Set(ids.filter(id => id.trim() !== ''))]

interface CatalogRead {
  readonly kind: CliKind
  /** The CLI to run, already resolved from the plugin's `cli.<kind>.binary` override or the driver's own name. */
  readonly binary: string
  /** Leading arguments from that override, before the source's own. */
  readonly args: ReadonlyArray<string>
  /** The profile's environment: the account the read answers for, selected by environment only. */
  readonly environment: ProfileEnvironment
  /** The exact ids the installation lists for this kind (`cli.<kind>.models`). */
  readonly configured: ReadonlyArray<string>
  readonly runner: CliRunner
  readonly timeout: number
  readonly cwd?: string | undefined
}

/**
 * Reads one profile's catalog. A CLI that refuses, is missing or times out does not fail the caller: the reading says
 * `unavailable` (or falls back to the configured ids) so `agents.list` still answers with its agents.
 */
export const readCatalog = (input: CatalogRead): Effect.Effect<CatalogReading, never, Kernel> =>
  Effect.gen(function* () {
    const configured = dedupe(input.configured)
    const source = catalogSourceOf(input.kind)
    const configuredReading = (why: string): CatalogReading =>
      configured.length === 0
        ? { ids: [], state: 'unavailable', detail: why }
        : { ids: configured, state: 'configured', detail: `${why} Listing the ${configured.length} id(s) this installation configured.` }
    if (source === undefined) return configuredReading(catalogUnknown[input.kind])
    const output = yield* (
      input.runner
        .run({
          binary: input.binary,
          args: [...input.args, ...source.args],
          environment: input.environment,
          cwd: input.cwd,
          stdin: source.stdin,
          done: source.done,
          timeout: input.timeout,
        })
        // One span per catalog read, with the kind and no payload: the read names its profile only through the environment.
        .pipe(Effect.withSpan('account catalog run', { attributes: { kind: input.kind } }), Effect.option)
    )
    if (Option.isNone(output)) return configuredReading(`${input.binary} did not answer its model list.`)
    const answer: CliOutput = output.value
    if (answer.exitCode !== 0 && answer.stdout.length === 0)
      return configuredReading(`${input.binary} could not list its models (exit ${answer.exitCode ?? 'signal'}).`)
    const read = Option.getOrElse(source.parse(answer.stdout), () => configuredReading(`${input.binary} answered no model list.`))
    // An installation's own list stands in whenever the CLI listed nothing: a refused request, an older build, or a
    // login with no models says nothing about ids a person checked against that CLI's picker.
    return read.ids.length === 0 ? configuredReading(read.detail) : read
  })
