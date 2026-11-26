import { Kernel } from '@maocode/kernel'
import { Cause, Clock, Effect, Option } from 'effect'
import { BoardRules } from './board.ts'
import {
  backlogTrackerFetch,
  backlogTrackerPush,
  type Comment,
  type Item,
  type Principal,
  type ReconcileFlag,
  type SyncReport,
  type TrackerChange,
  type TrackerIssue,
  type TrackerSource,
} from './contracts.ts'
import { ItemRefs } from './refs.ts'
import type { Backlog } from './service.ts'

const tagPattern = /^[\p{L}\p{N}][\p{L}\p{N}._/-]{0,39}$/u
const tagsOf = (labels: ReadonlyArray<string>) =>
  labels
    .map(label => label.trim().replace(/\s+/gu, '-'))
    .filter(label => tagPattern.test(label))
    .slice(0, 20)

/**
 * Two-way sync with one tracker (Symphony SY2/SY3, dshfiles' sync engine reduced to what a board needs). The tracker is
 * the authority for its issue's text; the board is the authority for its own status. A disagreement on status (closed,
 * reopened or deleted there) becomes an attention flag a person resolves; the sync never moves an item to done.
 */
export const syncSource = (backlog: Backlog, source: TrackerSource) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const actor: Principal = { id: `tracker:${source.id}`, kind: 'service' }
    const report: {
      imported: Array<string>
      updated: Array<string>
      pushed: Array<{ id: string; change: string }>
      flagged: Array<ReconcileFlag>
      started: Array<{ id: string; runId: string }>
      deferred: Array<ReconcileFlag>
    } = {
      imported: [],
      updated: [],
      pushed: [],
      flagged: [],
      started: [],
      deferred: [],
    }
    const board = backlog.board
    const pushing = source.push !== false

    const push = (item: Item, change: TrackerChange, label: string) =>
      Effect.map(kernel.invoke(backlogTrackerPush, { source, key: item.external?.key ?? '', change }), result => {
        report.pushed.push({ id: item.id, change: label })
        return result
      })

    // ── Push: what changed here since the last sync ──
    const mine = (yield* backlog.store.all()).filter(item => item.external?.source === source.id && item.external.state !== 'missing')
    if (pushing)
      yield* Effect.forEach(
        mine,
        item =>
          Effect.gen(function* () {
            const external = item.external
            if (external === null) return
            const closedHere = board.isClosed(item)
            const changedHere = item.updatedAt > external.syncedAt
            const comments = (yield* backlog.store.comments(item.id)).filter(comment => comment.externalId === null)
            yield* Effect.forEach(
              comments,
              comment =>
                Effect.flatMap(push(item, { _tag: 'Comment', body: `${comment.body}\n\n— ${comment.author.id} via maocode b:${item.id}` }, 'comment'), result =>
                  backlog.store.setCommentExternal(comment.id, result.externalId ?? `pushed:${comment.id}`),
                ),
              { discard: true },
            )
            // A flagged disagreement waits for a person; once they move the item, its column is what the tracker gets.
            const wanted =
              item.attention === 'tracker'
                ? null
                : closedHere && external.state === 'open'
                  ? 'closed'
                  : !closedHere && external.state === 'closed'
                    ? 'open'
                    : null
            if (wanted !== null)
              yield* push(
                item,
                {
                  _tag: 'SetState',
                  state: wanted,
                  comment: wanted === 'closed' ? `${item.status} in maocode (b:${item.id}).` : `Reopened in maocode (b:${item.id}).`,
                },
                wanted === 'closed' ? 'close' : 'reopen',
              )
            if (wanted !== null || comments.length > 0)
              yield* backlog.serialized(
                Effect.flatMap(backlog.load(item.id), latest =>
                  backlog.commit(
                    { ...latest, external: latest.external === null ? null : { ...latest.external, state: wanted ?? latest.external.state } },
                    wanted === null ? null : { actor, kind: 'synced', text: `${wanted === 'closed' ? 'closed' : 'reopened'} ${external.key} on ${source.id}` },
                    { synced: !changedHere || wanted !== null },
                  ),
                ),
              )
          }),
        { discard: true },
      )

    // ── Pull: what changed there ──
    const fetched = yield* kernel.invoke(backlogTrackerFetch, { source })
    const seen = new Set<string>()
    yield* Effect.forEach(
      fetched.issues,
      issue =>
        Effect.gen(function* () {
          seen.add(issue.key)
          const existing = yield* backlog.store.byExternal(source.id, issue.key)
          if (Option.isNone(existing)) {
            if (source.importNew === false || issue.state === 'closed') return
            const created = yield* importIssue(backlog, source, issue, actor)
            report.imported.push(created.id)
            return
          }
          const outcome = yield* pullIssue(backlog, source, existing.value, issue, actor)
          if (outcome.updated) report.updated.push(existing.value.id)
          report.flagged.push(...outcome.flags)
        }),
      { discard: true },
    )
    const missing = mine.filter(item => item.external !== null && !seen.has(item.external.key))
    yield* Effect.forEach(
      missing,
      item =>
        backlog.serialized(
          Effect.flatMap(backlog.load(item.id), latest => {
            const reason = `${latest.external?.key ?? '?'} is no longer on ${source.id} (deleted, transferred or filtered out)`
            report.flagged.push({ id: item.id, reason })
            return backlog.commit(
              { ...latest, attention: 'tracker', attentionNote: reason, external: latest.external === null ? null : { ...latest.external, state: 'missing' } },
              { actor, kind: 'attention', text: reason },
              { synced: true },
            )
          }),
        ),
      { discard: true },
    )
    return report
  }).pipe(
    Effect.flatMap(report =>
      Effect.gen(function* () {
        yield* backlog.store.recordSync(source.id, yield* Clock.currentTimeMillis, null)
        return { source: source.id, ...report, error: null } satisfies SyncReport
      }),
    ),
    Effect.catchCause(cause =>
      Effect.gen(function* () {
        const error = Cause.pretty(cause).split('\n')[0] ?? 'sync failed'
        yield* backlog.store.recordSync(source.id, yield* Clock.currentTimeMillis, error).pipe(Effect.ignore)
        return { source: source.id, imported: [], updated: [], pushed: [], flagged: [], started: [], deferred: [], error } satisfies SyncReport
      }),
    ),
    Effect.withSpan('backlog sync', { attributes: { source: source.id, kind: source.kind } }),
  )

const remoteComments = (backlog: Backlog, item: Item, issue: TrackerIssue, source: TrackerSource) =>
  Effect.gen(function* () {
    const known = new Set((yield* backlog.store.comments(item.id)).flatMap(comment => (comment.externalId === null ? [] : [comment.externalId])))
    const fresh = issue.comments.filter(comment => !known.has(comment.id))
    yield* Effect.forEach(
      fresh,
      remote =>
        backlog.store.addComment({
          id: crypto.randomUUID(),
          item: item.id,
          author: { id: `${source.kind}:${remote.author}`, kind: 'external' },
          body: remote.body,
          at: remote.at,
          externalId: remote.id,
        } satisfies Comment),
      { discard: true },
    )
    return fresh.length
  })

const importIssue = (backlog: Backlog, source: TrackerSource, issue: TrackerIssue, actor: Principal) =>
  backlog.serialized(
    Effect.gen(function* () {
      const at = yield* Clock.currentTimeMillis
      const id = yield* backlog.nextId
      let item: Item = {
        id,
        title: issue.title.trim().slice(0, 200) || issue.key,
        body: issue.body.slice(0, 20_000),
        status: backlog.board.columns[0]?.id ?? 'inbox',
        priority: 'none',
        tags: tagsOf(issue.labels),
        assignee: null,
        parent: null,
        attention: 'none',
        attentionNote: null,
        links: [],
        claim: null,
        external: { source: source.id, key: issue.key, url: issue.url, state: issue.state, version: issue.version, syncedAt: at },
        budgetMicros: null,
        revision: 0,
        createdBy: actor,
        createdAt: at,
        updatedAt: at,
      }
      if (issue.url !== '') item = BoardRules.withLink(item, { type: 'url', target: issue.url, relation: 'related', at })
      const written = yield* backlog.commit(item, { actor, kind: 'created', text: `imported ${issue.key} from ${source.id}` }, { synced: true })
      yield* remoteComments(backlog, written, issue, source)
      return written
    }),
  )

const pullIssue = (backlog: Backlog, source: TrackerSource, item: Item, issue: TrackerIssue, actor: Principal) =>
  backlog.serialized(
    Effect.gen(function* () {
      const latest = yield* backlog.load(item.id)
      const external = latest.external
      if (external === null) return { updated: false, flags: [] }
      const flags: Array<ReconcileFlag> = []
      const added = yield* remoteComments(backlog, latest, issue, source)
      const changedHere = latest.updatedAt > external.syncedAt
      let next: Item = latest
      const notes: Array<string> = []
      if (issue.version !== external.version && (issue.title !== latest.title || issue.body !== latest.body)) {
        if (changedHere) {
          const reason = `${issue.key} was edited on ${source.id} and here; the local text was kept`
          flags.push({ id: latest.id, reason })
          next = { ...next, attention: 'tracker', attentionNote: reason }
        } else {
          next = { ...next, title: issue.title.trim().slice(0, 200) || latest.title, body: issue.body.slice(0, 20_000) }
          notes.push('text')
        }
      }
      if (issue.state !== external.state) {
        const closedHere = backlog.board.isClosed(latest)
        const disagree = (issue.state === 'closed') !== closedHere
        if (disagree) {
          const reason =
            issue.state === 'closed'
              ? `${issue.key} was closed on ${source.id}; move b:${latest.id} to done to agree, or move it to reopen the issue`
              : `${issue.key} was reopened on ${source.id}; move b:${latest.id} back to todo, or to done to close it again`
          flags.push({ id: latest.id, reason })
          next = { ...next, attention: 'tracker', attentionNote: reason }
        }
        notes.push(`state ${issue.state}`)
      }
      const refs = ItemRefs.inText(issue.body).filter(ref => ref !== latest.id)
      const at = yield* Clock.currentTimeMillis
      // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- a few refs per issue
      for (const ref of refs)
        if (Option.isSome(yield* backlog.store.find(ref))) next = BoardRules.withLink(next, { type: 'item', target: ref, relation: 'related', at })
      next = { ...next, external: { ...external, state: issue.state, version: issue.version, url: issue.url } }
      const unchanged = next === latest || (notes.length === 0 && flags.length === 0 && added === 0 && issue.version === external.version)
      if (unchanged) return { updated: false, flags }
      const text = [...notes, ...(added > 0 ? [`${added} comment(s)`] : []), ...flags.map(flag => flag.reason)].join('; ')
      // Keep a local edit detectable: only stamp the sync when nothing here is waiting to be pushed.
      yield* backlog.commit(next, { actor, kind: flags.length > 0 ? 'attention' : 'synced', text }, { synced: !changedHere })
      return { updated: notes.length > 0 || added > 0, flags }
    }),
  )
