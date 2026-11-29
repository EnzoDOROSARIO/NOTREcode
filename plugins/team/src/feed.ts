import { makeRedactor, type Redactor } from '@maocode/federation/redaction'
import type { Thread } from '@maocode/threads/contracts'
import { Effect } from 'effect'
import type { TeamVisibilityLevel } from './contracts.ts'
import { type FeedAttendance, nobodyWatching } from './presence.ts'
import { Visibility, type VisibilityRow } from './visibility.ts'

/**
 * What a teammate sees of one installation's threads: only the ones its visibility lets it see, with the title, the shared
 * repository key, the level and the run state, never a transcript. `team.feed` joins these rows from every member of a
 * team; `team.peer.feed` answers them for the caller's installation.
 *
 * A row is the enumerated fields and nothing else, and its title goes through the federation redactor here rather than on
 * the way out: a title is free text a person typed, so it may hold a credential or a home path, and a teammate must read
 * the same redacted title whether federation's own redaction is on or off.
 */

/** Replaces what a title may not carry; `team.feed` takes an installation's own rules, the default is federation's. */
export type Redact = (text: string) => string

/**
 * The default redactor, built once on first use: `makeRedactor` reads the home path and the named environment values when
 * it is made, so it never runs per row and a title costs one pass over the compiled rules. `Feed.rows` is the pure
 * projection both `team.feed` and `team.peer.feed` build their rows with, so the redactor it falls back to is made here
 * rather than injected by the plugin.
 */
let peerRedactor: Redactor | undefined
const redactTitle: Redact = text => {
  // oxlint-disable-next-line effect-antislop/no-domain-effect-run
  peerRedactor ??= Effect.runSync(makeRedactor(undefined))
  return peerRedactor.text(text).text
}

/** One visible thread with the level it resolved to and the owner-keyed id a teammate refers to it by. */
export interface VisibleThread {
  readonly thread: Thread
  readonly resource: string
  readonly level: 'team' | 'steerable'
}

/** One local thread with the visibility level it resolved to, before the private ones are dropped. */
export interface TeamThread {
  readonly thread: Thread
  readonly resource: string
  readonly level: TeamVisibilityLevel
}

/** The run a teammate may see: its id and state, and nothing of its input or output. */
export interface FeedRun {
  readonly id: string
  readonly status: string
}

/** One row of `team.feed`, in the shape the contract answers: never a message, never a hint of a private thread. */
export interface FeedRow {
  readonly team: string
  readonly thread: string
  readonly title: string
  readonly project: string
  /** This installation's name in the roster (the owner of the thread). */
  readonly owner: string
  readonly level: 'team' | 'steerable'
  readonly updatedAt: number
  readonly run: FeedRun | null
  /** People watching the thread right now, counted on the installation that hosts it; never who they are. */
  readonly watchers: number
  /** True when a person watches it now: an agent run is the row's `run`, never an audience. */
  readonly attended: boolean
}

/** The feed rules: which threads a team may see, and how rows from several installations join. */
export class Feed {
  /** The threads of one installation that this team may see, resolved through the thread-then-project precedence. */
  static readonly shown = (threads: ReadonlyArray<TeamThread>): ReadonlyArray<VisibleThread> =>
    threads.flatMap(each => (Visibility.visible(each.level) ? [{ thread: each.thread, resource: each.resource, level: each.level }] : []))

  /** The same, resolving the level first: the threads of one installation this team may see. */
  static readonly visible = (options: {
    readonly threads: ReadonlyArray<Thread>
    readonly rows: ReadonlyArray<VisibilityRow>
    /** The owner-keyed id of a local thread: `mao://<this installation>/thread/<id>`. */
    readonly resourceOf: (thread: string) => string
  }): ReadonlyArray<VisibleThread> =>
    Feed.shown(
      options.threads.map(thread => ({
        thread,
        resource: options.resourceOf(thread.id),
        level: Visibility.resolve({ thread: thread.id, project: thread.project, rows: options.rows }),
      })),
    )

  /** The rows one installation contributes, with the run state of each thread when it knows one. */
  static readonly rows = (options: {
    readonly team: string
    readonly repoKey: string
    readonly owner: string
    readonly visible: ReadonlyArray<VisibleThread>
    readonly runs?: ReadonlyMap<string, FeedRun> | undefined
    /** Who watches each thread on this installation, from `presence.list`; absent when it is not served. */
    readonly attendance?: ReadonlyMap<string, FeedAttendance> | undefined
    /** The redactor titles go through: an installation's own rules, or federation's defaults when omitted. */
    readonly redact?: Redact | undefined
  }): ReadonlyArray<FeedRow> =>
    options.visible.map(({ thread, resource, level }) => {
      const attendance = options.attendance?.get(thread.id) ?? nobodyWatching
      return {
        team: options.team,
        thread: resource,
        title: (options.redact ?? redactTitle)(thread.title),
        project: options.repoKey,
        owner: options.owner,
        level,
        updatedAt: thread.updatedAt,
        run: options.runs?.get(thread.id) ?? null,
        watchers: attendance.watchers,
        attended: attendance.attended,
      }
    })

  /** Newest first, one row per thread: two installations answering about the same thread never double it. */
  static readonly merge = (rows: ReadonlyArray<FeedRow>): ReadonlyArray<FeedRow> => {
    const byThread = new Map<string, FeedRow>()
    for (const row of rows) if (!byThread.has(row.thread)) byThread.set(row.thread, row)
    return [...byThread.values()].sort(
      (left, right) => right.updatedAt - left.updatedAt || (left.thread < right.thread ? -1 : left.thread > right.thread ? 1 : 0),
    )
  }
}
