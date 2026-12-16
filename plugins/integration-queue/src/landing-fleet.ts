import { Option, Schema } from 'effect'
import type { LandingHistoryRow, LandingQueueEntry, LandingStatus, LandingVerdict } from './contracts.ts'

/**
 * The fleet landing queue's two files as data, decoded once: `land-queue.txt` (one `<id12> <bookmark>` line, top first)
 * and `ledger.tsv` (one event per line: `<n>\t<time>\t<bookmark>\t<state>\t<detail>`). The shell consumer
 * (`tooling/land-queue/landq.sh`) owns both; this module only reads their shapes and never rewrites one, except through
 * the writes below that serialize what `landing.reorder` and `landing.drop` edit.
 *
 * A malformed line is skipped, not fatal: the ledger is written by several hosts and a line nobody can read must not hide
 * the queue behind it.
 */

/** One line of `land-queue.txt`. */
interface FleetLine {
  readonly id: string
  readonly bookmark: string
}

/** One event of `ledger.tsv`. */
interface FleetEvent {
  readonly n: number | null
  readonly at: string
  readonly bookmark: string
  readonly state: LandingStatus
  readonly detail: string
}

const idPattern = /^[0-9a-f]{12}$/u
const timePattern = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/u
const statuses = new Set<string>(['queued', 'held', 'running', 'pushed', 'refused', 'host-failed', 'cancelled'])
const verdicts = new Set<string>(['pushed', 'refused', 'host-failed', 'cancelled'])

const isStatus = (value: string): value is LandingStatus => statuses.has(value)
const isVerdict = (value: string): value is LandingVerdict => verdicts.has(value)

/** The queue file's lines, in order, skipping blank lines and lines that do not name a 12-hex id and a bookmark. */
const parseQueue = (text: string): ReadonlyArray<FleetLine> =>
  text.split('\n').flatMap(line => {
    const fields = line.trim().split(/\s+/u)
    const [id, bookmark] = fields
    if (id === undefined || bookmark === undefined || !idPattern.test(id)) return []
    return [{ id, bookmark }]
  })

/** Every well-formed event the ledger holds, in the order it was appended. `raw` keeps each detail byte for byte. */
const parseLedger = (text: string, options?: { readonly raw?: boolean }): ReadonlyArray<FleetEvent> =>
  text.split('\n').flatMap(line => {
    if (line.trim() === '') return []
    const [n, at, bookmark, state, ...rest] = line.split('\t')
    if (n === undefined || at === undefined || bookmark === undefined || state === undefined) return []
    if (!timePattern.test(at) || !isStatus(state) || bookmark === '') return []
    const parsed = Number.parseInt(n, 10)
    return [{ n: Number.isFinite(parsed) ? parsed : null, at, bookmark, state, detail: options?.raw === true ? rest.join('\t') : rest.join('\t').trim() }]
  })

/** What a ledger detail carries beside its verdict, or null where it carries none. */
interface DefinedVerdict {
  readonly lane: number | null
  readonly lander: string | null
  /** The `gate 3m00s` a pushed row carries, in seconds. */
  readonly gateSeconds: number | null
  /** The `gate=tests` a refusal names, without its `gate=` prefix. */
  readonly gate: string | null
  /** The first failing test a refusal names (`first new: …`), not the conflicts a conflict row lists. */
  readonly firstRed: string | null
  /** The commit a pushed event names (`(git batch of 1) 8f3a2c1`). */
  readonly sha: string | null
}

/** The word the ledger uses for a gate time: `3m00s` for 180 seconds, `42s` under a minute. */
const gateTextOf = (seconds: number | null): string | null =>
  seconds === null ? null : seconds < 60 ? `${String(seconds)}s` : `${String(Math.floor(seconds / 60))}m${String(seconds % 60).padStart(2, '0')}s`

const laneOf = (detail: string): number | null => {
  const match = /\(lane (\d+)\)/u.exec(detail)
  return match?.[1] === undefined ? null : Number.parseInt(match[1], 10)
}

/** The lander a batch event names (`batch of 2 on build-box (lane 2)`). */
const landerOf = (detail: string): string | null => /batch of \d+ on ([A-Za-z0-9._-]+)/u.exec(detail)?.[1] ?? null

const gateSecondsOf = (detail: string): number | null => {
  const match = /gate (?:(\d+)m)?(\d+)s\b/u.exec(detail)
  if (match?.[2] === undefined) return null
  const minutes = match[1] === undefined ? 0 : Number.parseInt(match[1], 10)
  return minutes * 60 + Number.parseInt(match[2], 10)
}

/** The `gate=tests` a refusal names, up to the fields that follow it. */
const gateOf = (detail: string): string | null => /(?:^|\s)gate=([A-Za-z][A-Za-z0-9_-]*)/u.exec(detail)?.[1] ?? null

/** The `first={...}` a gate refusal names: one task record, or a fragment the ledger cut short. */
const FirstRecord = Schema.Struct({
  task: Schema.optionalKey(Schema.String),
  key: Schema.optionalKey(Schema.String),
  ok: Schema.optionalKey(Schema.Boolean),
  millis: Schema.optionalKey(Schema.Number),
  detail: Schema.optionalKey(Schema.String),
})
const decodeFirstRecord = Schema.decodeUnknownOption(Schema.fromJsonString(FirstRecord))

const escapeCode = String.fromCharCode(27)
const plainText = (text: string): string =>
  text
    .split(escapeCode)
    .map((part, index) => (index === 0 ? part : part.replace(/^\[[0-9;]*m/u, '')))
    .join('')

const decodeJsonString = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.String))

/** A JSON string body as text, whether or not the ledger kept its closing quote. */
const unescapeFragment = (raw: string): string => {
  const decoded = decodeJsonString(`"${raw}"`)
  if (Option.isSome(decoded)) return decoded.value

  return raw.replace(/\\n/gu, '\n').replace(/\\t/gu, '\t').replace(/\\r/gu, '\r').replace(/\\"/gu, '"').replace(/\\\\/gu, '\\')
}

/** The one line of a check's output a person reads: the rule or error, never the code frame above it. */
const firstFailureLine = (text: string): string | null => {
  const lines = plainText(text)
    .split('\n')
    .map(line => line.trim())
    .filter(
      line =>
        line !== '' &&
        !/^[`|,;:\-\s]+$/u.test(line) &&
        !/^\d+\s*\|/u.test(line) &&
        !/^Found \d+ warnings?/u.test(line) &&
        !line.startsWith('Finished in ') &&
        !line.startsWith('Checking formatting'),
    )
  const rule = lines.find(line => /^(?:x|✗|error)\b/u.test(line))
  const format = lines.find(line => /format issues found|code style issues|not formatted/iu.test(line))
  const chosen = rule ?? format ?? lines[0]
  if (chosen === undefined) return null
  const cleaned = chosen
    .replace(/^[x✗]\s+/u, '')
    .replace(/\s*\(;.*$/u, '')
    .replace(/[\s(;,]+$/u, '')
    .trim()
  if (cleaned === '') return null

  return cleaned.length > 200 ? `${cleaned.slice(0, 199)}…` : cleaned
}

/** The first failure named by a refusal's `first={...}` record or its cut-short fragment. */
const firstRedFromRecord = (detail: string): string | null => {
  const match = /(?:^|\s)first=(\{.*)$/u.exec(detail)
  if (match === null) return null
  const raw = match[1] ?? ''
  const decoded = decodeFirstRecord(raw)
  if (Option.isSome(decoded)) {
    const inner = decoded.value.detail
    return inner === undefined ? null : firstFailureLine(inner)
  }
  const fragment = /"detail":"((?:\\.|[^"\\])*)/u.exec(raw)?.[1]
  return fragment === undefined ? null : firstFailureLine(unescapeFragment(fragment))
}

/** The `first new:` test a refusal names, up to the status fields that follow it; else the `first={...}` record. */
const firstRedOf = (detail: string): string | null => {
  const match = /first new: ([^;]+)/u.exec(detail)
  if (match?.[1] !== undefined) return match[1].trim()

  return firstRedFromRecord(detail)
}

/** The commit a pushed event names, `(git batch of 2) 8f3a2c1`, up to the gate time that follows it. */
const shaOf = (detail: string): string | null => /\(git batch of \d+\) ([0-9a-f]{7,40})\b/u.exec(detail)?.[1] ?? null

const definedVerdict = (detail: string): DefinedVerdict => ({
  lane: laneOf(detail),
  lander: landerOf(detail),
  gateSeconds: gateSecondsOf(detail),
  gate: gateOf(detail),
  firstRed: firstRedOf(detail),
  sha: shaOf(detail),
})

/** The ledger's last event for each bookmark, the one that says where that line stands now. */
const lastEvents = (events: ReadonlyArray<FleetEvent>): ReadonlyMap<string, FleetEvent> => {
  const byBookmark = new Map<string, FleetEvent>()
  for (const event of events) byBookmark.set(event.bookmark, event)
  return byBookmark
}

/** `landing.queue`: the file's order, each line answered with its last event. */
const queueEntries = (input: { readonly queue: string; readonly ledger: string }): ReadonlyArray<LandingQueueEntry> => {
  const last = lastEvents(parseLedger(input.ledger))
  return parseQueue(input.queue).map((line, index) => {
    const event = last.get(line.bookmark)
    const defined = event === undefined ? null : definedVerdict(event.detail)
    const running = event?.state === 'running' ? defined : null
    return {
      position: index + 1,
      id: line.id,
      bookmark: line.bookmark,
      status: event?.state ?? 'queued',
      since: event?.at ?? null,
      detail: event?.detail ?? null,
      lane: running?.lane ?? null,
      lander: running?.lander ?? null,
      gate: defined?.gate ?? null,
      firstRed: defined?.firstRed ?? null,
      sha: defined?.sha ?? null,
    }
  })
}

/**
 * `landing.history`: the settled events, newest first. A settled row inherits the lane and the lander of the batch that
 * ran it (its own detail carries neither), and a pushed row adds the gate time; `total` is every verdict the ledger
 * holds for that bookmark (or for every bookmark), not only the page asked for.
 */
interface HistoryPage {
  readonly rows: ReadonlyArray<LandingHistoryRow>
  readonly total: number
}

const historyRows = (input: { readonly ledger: string; readonly limit: number; readonly bookmark?: string | undefined }): HistoryPage => {
  const running = new Map<string, DefinedVerdict>()
  const settled: Array<LandingHistoryRow> = []
  for (const event of parseLedger(input.ledger)) {
    if (input.bookmark !== undefined && event.bookmark !== input.bookmark) continue
    const defined = definedVerdict(event.detail)
    if (event.state === 'running') {
      running.set(event.bookmark, defined)
      continue
    }
    if (!isVerdict(event.state)) continue
    const batch = running.get(event.bookmark)
    settled.push({
      n: event.n,
      at: event.at,
      bookmark: event.bookmark,
      verdict: event.state,
      lane: batch?.lane ?? null,
      lander: batch?.lander ?? null,
      gateSeconds: defined.gateSeconds,
      gateText: gateTextOf(defined.gateSeconds),
      gate: defined.gate,
      sha: defined.sha,
      firstRed: defined.firstRed,
      detail: event.detail,
    })
  }
  return { rows: settled.toReversed().slice(0, input.limit), total: settled.length }
}

/** The file one write leaves: the same lines, no trailing spaces, one newline after the last. */
const serializeQueue = (lines: ReadonlyArray<FleetLine>): string =>
  lines.length === 0 ? '' : `${lines.map(line => `${line.id} ${line.bookmark}`).join('\n')}\n`

/** The fleet queue's files as one boundary: the shell scripts own their shape, and this is the only reader of it. */
export const LandingQueueFiles = { parseQueue, parseLedger, queueEntries, historyRows, serializeQueue }
