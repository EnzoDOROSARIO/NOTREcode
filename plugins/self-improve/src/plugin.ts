import {
  type ApprovalRequired,
  contribute,
  contributeEach,
  CurrentInvocation,
  definePlugin,
  invoke,
  Kernel,
  type OperationDenied,
  whenLoaded,
} from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp/contracts'
import { modelsInvoke } from '@maocode/models/contracts'
import { type RunSummary, runsReject, runsRetry } from '@maocode/runs/contracts'
import { migrate } from '@maocode/storage-sqlite'
import { type Message, messagesSend } from '@maocode/threads/contracts'
import { fsApplyPatch } from '@maocode/tools-core/contracts'
import { Cause, Clock, Effect, Exit, Schema, Stream } from 'effect'
import { SqlClient } from 'effect/sql'
import {
  type FrictionEvent,
  improveApply,
  improveDismiss,
  improveProposals,
  improveRecord,
  improveReview,
  improveSignals,
  operations,
  type Proposal,
  ProposalApplyFailed,
  ProposalNotFound,
  ProposalNotOpen,
  type Signal,
  type SignalKind,
} from './contracts.ts'
import { Friction } from './signals.ts'
import { defaultThresholds, SelfImproveOptions } from './settings.ts'
import { makeStore, migrations, type Store } from './store.ts'

export { SelfImproveOptions } from './settings.ts'

export const defaultReviewModel = 'deepseek/deepseek-chat'

const decodeOptions = Schema.decodeUnknownEffect(SelfImproveOptions)

/** Threads whose last author kind the correction collector remembers; the oldest is forgotten beyond it. */
const maxTrackedThreads = 1_000

const errorTagOf = (error: unknown): string =>
  typeof error === 'object' && error !== null && '_tag' in error && typeof error._tag === 'string' ? error._tag : 'Defect'

/**
 * A tagged error without a `message` (`WorkspaceNotFound { thread }`) is described by its scalar fields, so its sample
 * says which thread instead of repeating the tag three times.
 */
const errorTextOf = (error: unknown): string => {
  if (typeof error !== 'object' || error === null) return String(error)
  const message = 'message' in error && typeof error.message === 'string' ? error.message : ''
  const hint = 'hint' in error && typeof error.hint === 'string' ? ` (hint: ${error.hint})` : ''
  if (message !== '') return `${message}${hint}`
  const fields = Object.entries(error)
    .filter(([key, value]) => key !== '_tag' && key !== 'hint' && (typeof value === 'string' || typeof value === 'number'))
    .map(([key, value]) => `${key}=${String(value)}`)
  return `${fields.join(' ')}${hint}`.trim()
}

const excerptOfFailure = (error: unknown): string => {
  const tag = errorTagOf(error)
  const text = errorTextOf(error)
  return text === '' ? tag : `${tag}: ${Friction.errorSignature(text)} — ${text}`
}

const proposalLines = [
  {
    each: 'proposals',
    lines: ['{id}  {status}  {target}  {title}  ({hits} hits, {threads} thread(s))'],
    empty: 'no proposals',
  },
]

/** Rendered once as data: `mao improve …`, the TUI and the palette print the same text (dogfooding F19: they printed JSON). */
const exposures = exposeTools({
  name: 'self-improve',
  entries: [
    {
      _tag: 'Tool' as const,
      operation: improveSignals.id,
      render: {
        _tag: 'Table' as const,
        rows: 'signals',
        columns: [
          { label: 'HITS', value: '{hits}' },
          { label: 'THREADS', value: '{threads}' },
          { label: 'RECURRING', value: '{recurring|yes:yes|no:-}' },
          { label: 'KEY', value: '{key}' },
        ],
        empty: 'no friction recorded yet: failed and slow calls, rejected approvals, retries and corrections show up here.',
        after: [{ status: '[[{@count|unless:0} signal(s) from {events} event(s); `mao improve review` turns the recurring ones into proposals]]' }],
      },
    },
    {
      _tag: 'Tool' as const,
      operation: improveReview.id,
      render: {
        _tag: 'Text' as const,
        lines: [
          ...proposalLines,
          { each: 'warnings', lines: [{ status: 'warning: {.}' }] },
          { status: '[[{proposals|count|unless:0} open proposal(s): `mao improve apply <id> --yes` or `mao improve dismiss <id> --reason …`]]' },
        ],
      },
    },
    { _tag: 'Tool' as const, operation: improveProposals.id, render: { _tag: 'Text' as const, lines: proposalLines } },
    { _tag: 'Tool' as const, operation: improveRecord.id },
    { _tag: 'Tool' as const, operation: improveDismiss.id },
    { _tag: 'Tool' as const, operation: improveApply.id, destructive: true },
  ],
})

/**
 * A self-improvement loop as a plugin: collectors record friction (failed and slow calls, rejected approvals, retried
 * runs, user corrections) into this plugin's own SQLite tables; `improve.review` turns recurring signals into proposals
 * a human reviews, dismisses or applies. Nothing changes a file without `improve.apply` and `confirm: true`.
 */
export const makeSelfImprovePlugin = (input: SelfImproveOptions = {}) =>
  definePlugin({
    id: 'self-improve',
    version: '0.1.0',
    operations,
    setup: Effect.gen(function* () {
      const options = yield* decodeOptions(input)
      const sql = yield* SqlClient.SqlClient
      const tablesReady = yield* Effect.cached(Effect.provideService(migrate({ plugin: 'self-improve', migrations }), SqlClient.SqlClient, sql))
      const store = makeStore({ sql, maxEvents: options.maxEvents ?? 5_000, tablesReady })
      const thresholds = { threads: options.recurring?.threads ?? defaultThresholds.threads, hits: options.recurring?.hits ?? defaultThresholds.hits }
      const slowMs = options.slowMs ?? 30_000
      const collectors = options.collectors ?? {}
      const review = options.review?.enabled === true ? options.review : undefined
      const ignoredErrors = new Set(options.ignoreErrors ?? ['RunSuspended'])

      const record = (event: {
        readonly kind: SignalKind
        readonly key: string
        readonly excerpt: string
        readonly operationId: string | null
        readonly durationMs: number | null
      }) =>
        Effect.gen(function* () {
          const invocation = yield* CurrentInvocation
          const recorded: FrictionEvent = {
            id: crypto.randomUUID(),
            key: event.key.slice(0, 200),
            kind: event.kind,
            operationId: event.operationId,
            thread: invocation.scope.thread ?? null,
            participantKind: invocation.participant.kind,
            excerpt: Friction.excerptOf(event.excerpt),
            durationMs: event.durationMs,
            at: yield* Clock.currentTimeMillis,
          }
          yield* store.insertEvent(recorded)
          return recorded
        })

      /** Collectors never fail or slow the call they observe beyond one insert; a storage failure is logged. */
      const quietly = (effect: Effect.Effect<unknown, unknown>) =>
        Effect.catchCause(Effect.asVoid(effect), cause => Effect.logWarning('self-improve: could not record a friction event', { cause: Cause.pretty(cause) }))

      const timedEach = contributeEach({
        select: operation =>
          (operation.kind === 'mutation' || (operation.kind === 'query' && collectors.queries === true)) && !operation.id.startsWith('improve.'),
        build: ({ id: operationId }) => ({
          phase: 'around',
          name: 'friction-timing',
          band: 'outermost',
          wrap: next => callInput => {
            const run = next(callInput)
            if (!Effect.isEffect(run)) return run
            return Effect.gen(function* () {
              const started = yield* Clock.currentTimeMillis
              const exit = yield* Effect.exit(run)
              const durationMs = (yield* Clock.currentTimeMillis) - started
              if (Exit.isFailure(exit)) {
                const error = Cause.squash(exit.cause)
                if (collectors.failures !== false && !Cause.hasInterruptsOnly(exit.cause) && !ignoredErrors.has(errorTagOf(error))) {
                  yield* quietly(
                    record({
                      kind: 'failure',
                      key: `failure:${operationId}:${errorTagOf(error)}`,
                      excerpt: excerptOfFailure(error),
                      operationId,
                      durationMs,
                    }),
                  )
                }
              } else if (collectors.slow !== false && durationMs >= slowMs) {
                yield* quietly(record({ kind: 'slow', key: `slow:${operationId}`, excerpt: `${operationId} took ${durationMs} ms`, operationId, durationMs }))
              }
              return yield* exit
            })
          },
        }),
      })

      const recentAuthors = new Map<string, string>()
      const observeMessage = (message: Message) =>
        Effect.gen(function* () {
          const previous = recentAuthors.get(message.thread)
          recentAuthors.delete(message.thread)
          recentAuthors.set(message.thread, message.author.kind)
          if (recentAuthors.size > maxTrackedThreads) {
            const oldest = recentAuthors.keys().next()
            if (oldest.done !== true) recentAuthors.delete(oldest.value)
          }
          if (message.author.kind !== 'human' || previous !== 'agent') return
          const text = message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])).join('\n')
          yield* Effect.forEach(
            Friction.correctionThemesOf(text),
            theme =>
              quietly(
                record({ kind: 'correction', key: `correction:${messagesSend.id}:${theme}`, excerpt: text, operationId: messagesSend.id, durationMs: null }),
              ),
            { discard: true },
          )
        })

      const runSignal = (kind: 'approval-rejected' | 'run-retried', operationId: string, run: RunSummary, reason: string | undefined) =>
        quietly(
          record({
            kind,
            key: `${kind}:${operationId}:${run.kind}`,
            excerpt: reason ?? run.reason ?? `${run.kind} is ${run.state} after ${operationId}`,
            operationId,
            durationMs: null,
          }),
        )

      const collectorContributions = [
        ...(collectors.failures === false && collectors.slow === false ? [] : [timedEach]),
        ...(collectors.runs === false
          ? []
          : [
              whenLoaded(
                contribute(runsReject).around({
                  name: 'friction-runs',
                  wrap: next => callInput =>
                    Effect.tap(next(callInput), output =>
                      output.recorded ? runSignal('approval-rejected', runsReject.id, output.run, callInput.reason) : Effect.void,
                    ),
                }),
              ),
              whenLoaded(
                contribute(runsRetry).around({
                  name: 'friction-runs',
                  wrap: next => callInput => Effect.tap(next(callInput), run => runSignal('run-retried', runsRetry.id, run, undefined)),
                }),
              ),
            ]),
        ...(collectors.corrections === false
          ? []
          : [
              whenLoaded(
                contribute(messagesSend).around({ name: 'friction-corrections', wrap: next => callInput => Effect.tap(next(callInput), observeMessage) }),
              ),
            ]),
      ]

      const askModel = (signals: ReadonlyArray<Signal>, model: string, maxOutputTokens: number) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const parts = yield* Stream.runCollect(
            kernel.stream(modelsInvoke, {
              model,
              system: Friction.reviewSystemPrompt,
              messages: [{ role: 'user', content: Friction.reviewUserPrompt(signals) }],
              maxOutputTokens,
            }),
          )
          return Array.from(parts)
            .flatMap(part => (part._tag === 'TextDelta' ? [part.delta] : []))
            .join('')
        })

      const runReview = (reviewInput: typeof improveReview.input.Type) =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis
          const { signals } = yield* store.signals({ since: reviewInput.since, recurringOnly: true, limit: reviewInput.limit ?? 20, thresholds })
          const warnings: Array<string> = []
          const reviewed = yield* Effect.forEach(signals, signal =>
            Effect.gen(function* () {
              const prior = yield* store.latestForKey(signal.key)
              if (prior === undefined || prior.status === 'open') return [{ signal, prior }]
              // No new evidence, no new attempt: a resolved key needs a recurring amount of fresh events first.
              const fresh = yield* store.countSince({ key: signal.key, at: prior.updatedAt })
              return fresh < thresholds.hits ? [] : [{ signal, prior: undefined }]
            }),
          )
          const candidates = reviewed.flat()
          const proposals = new Map<string, Proposal>(
            candidates.map(({ signal, prior }) => {
              const rule = Friction.ruleProposalFor(signal)
              return [
                signal.key,
                {
                  id: prior?.id ?? crypto.randomUUID(),
                  key: signal.key,
                  target: prior?.source === 'model' ? prior.target : rule.target,
                  title: prior?.source === 'model' ? prior.title : rule.title,
                  rationale: prior?.source === 'model' ? prior.rationale : rule.rationale,
                  hits: signal.hits,
                  threads: signal.threads,
                  samples: signal.samples,
                  patch: prior?.patch ?? null,
                  source: prior?.source ?? 'rules',
                  model: prior?.model ?? null,
                  status: 'open',
                  resolution: null,
                  createdAt: prior?.createdAt ?? now,
                  updatedAt: now,
                },
              ]
            }),
          )
          let usedModel: string | null = null
          if (review !== undefined && candidates.length > 0) {
            const model = review.model ?? defaultReviewModel
            const sent = candidates.slice(0, review.maxSignals ?? 10).map(candidate => candidate.signal)
            const answer = yield* Effect.result(askModel(sent, model, review.maxOutputTokens ?? 1_200))
            const parsed = answer._tag === 'Success' ? Friction.parseModelAnswer(answer.success) : undefined
            if (answer._tag === 'Failure')
              warnings.push(
                `the review model ${model} failed (${errorTagOf(answer.failure)}); rule proposals were kept. Check its account with models.list, or set review.enabled to false.`,
              )
            else if (parsed === undefined) warnings.push(`the review model ${model} did not answer with the expected JSON; rule proposals were kept.`)
            else {
              usedModel = model
              for (const refined of parsed) {
                const base = proposals.get(refined.key)
                if (base === undefined) {
                  warnings.push(`the review model answered for unknown key ${refined.key.slice(0, 80)}; ignored.`)
                  continue
                }
                const patch = refined.patch ?? null
                const safePatch = patch !== null && Friction.patchTouchesOnlyGuidance(patch) ? patch : null
                if (patch !== null && safePatch === null)
                  warnings.push(`the patch proposed for ${refined.key} touches files outside AGENTS.md, .agents/skills and docs; it was dropped.`)
                proposals.set(refined.key, {
                  ...base,
                  target: refined.target,
                  title: refined.title,
                  rationale: refined.rationale,
                  patch: safePatch,
                  source: 'model',
                  model,
                })
              }
            }
          }
          const stored = [...proposals.values()]
          yield* Effect.forEach(stored, store.putProposal, { discard: true })
          if (signals.length === 0) {
            const below = yield* store.signals({ since: reviewInput.since, recurringOnly: false, limit: 200, thresholds })
            if (below.signals.length > 0)
              warnings.push(
                `no signal is recurring yet: ${below.signals.length} key(s) were seen in fewer than ${thresholds.threads} threads and fewer than ${thresholds.hits} times. \`improve.signals\` lists them; plugins.builtin.self-improve.config.recurring lowers the bar.`,
              )
          }
          return { proposals: stored, model: usedModel, warnings }
        }).pipe(Effect.withSpan('self-improve review'))

      const openProposal = (store: Store, id: string) =>
        Effect.gen(function* () {
          const proposal = yield* store.proposal(id)
          if (proposal === undefined)
            return yield* new ProposalNotFound({ id, hint: 'list proposals with improve.proposals (status: "all") and use one of their ids' })
          if (proposal.status !== 'open')
            return yield* new ProposalNotOpen({
              id,
              status: proposal.status,
              hint: 'only open proposals change; run improve.review to refresh proposals from new evidence',
            })
          return proposal
        })

      const apply = (id: string) =>
        Effect.gen(function* () {
          const proposal = yield* openProposal(store, id)
          const now = yield* Clock.currentTimeMillis
          if (proposal.patch === null) {
            const accepted: Proposal = {
              ...proposal,
              status: 'accepted',
              resolution: `accepted as tracked work (${proposal.target}); it has no patch, so implement it by hand and prove it with a test`,
              updatedAt: now,
            }
            yield* store.putProposal(accepted)
            return accepted
          }
          const written = yield* invoke(fsApplyPatch, { patch: proposal.patch }).pipe(
            Effect.catch((error): Effect.Effect<never, ProposalApplyFailed | ApprovalRequired | OperationDenied> =>
              error._tag === 'ApprovalRequired' || error._tag === 'OperationDenied'
                ? Effect.fail(error)
                : Effect.fail(
                    new ProposalApplyFailed({
                      id,
                      message: `the patch could not be applied: ${errorTagOf(error)}: ${Friction.excerptOf(errorTextOf(error))}`,
                      hint: 'nothing was written; load tools-core if fs.applyPatch is missing, or dismiss this proposal and apply the change by hand',
                    }),
                  ),
            ),
          )
          const paths = written.changes.map(change => change.path)
          const applied: Proposal = {
            ...proposal,
            status: 'applied',
            resolution: `wrote ${paths.join(', ')}; \`jj diff\` shows it and \`jj restore ${paths.join(' ')}\` reverses it`,
            updatedAt: now,
          }
          yield* store.putProposal(applied)
          return applied
        })

      const dismiss = (dismissInput: typeof improveDismiss.input.Type) =>
        Effect.gen(function* () {
          const proposal = yield* openProposal(store, dismissInput.id)
          const dismissed: Proposal = { ...proposal, status: 'dismissed', resolution: dismissInput.reason, updatedAt: yield* Clock.currentTimeMillis }
          yield* store.putProposal(dismissed)
          return dismissed
        })

      return [
        whenLoaded(exposures),
        ...collectorContributions,
        contribute(improveRecord).impl({
          name: 'sqlite',
          strength: 'default',
          run: recordInput =>
            record({
              kind: recordInput.kind,
              key: recordInput.key,
              excerpt: recordInput.excerpt,
              operationId: recordInput.operationId ?? null,
              durationMs: recordInput.durationMs ?? null,
            }),
        }),
        contribute(improveSignals).impl({
          name: 'sqlite',
          strength: 'default',
          run: query => store.signals({ kind: query.kind, since: query.since, recurringOnly: query.recurring === true, limit: query.limit ?? 20, thresholds }),
        }),
        contribute(improveReview).impl({ name: 'rules', strength: 'default', run: runReview }),
        contribute(improveProposals).impl({
          name: 'sqlite',
          strength: 'default',
          run: query => Effect.map(store.proposals({ status: query.status ?? 'open', limit: query.limit ?? 50 }), proposals => ({ proposals })),
        }),
        contribute(improveApply).impl({ name: 'fs-apply-patch', strength: 'default', run: applyInput => apply(applyInput.id) }),
        contribute(improveDismiss).impl({ name: 'sqlite', strength: 'default', run: dismiss }),
      ]
    }),
  })

/** Collectors on, model review off. */
export const selfImprovePlugin = makeSelfImprovePlugin()
