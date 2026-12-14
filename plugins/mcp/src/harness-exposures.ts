import type { Exposure } from '@notrecode/runtime-contracts/exposure'

/**
 * Every built-in operation, classified: offered as a tool (an agent tool, an MCP tool, a generated `notre` command and a
 * web palette action from this one entry) or kept internal with the reason. Plugins that already mark their own
 * operations with `exposeTools` (backlog, budgets, delegation, plugin-manager, relay, reviews, envelopes, self-improve,
 * skills, triggers) are not repeated here except to add a `render`; entries merge by operation, later fields winning.
 *
 * `pnpm run audit` reads these entries: an operation that is neither a `Tool` nor an `Internal` here or in its plugin is
 * reported as unclassified. A `render` replaces a hand-written CLI renderer; `apps/cli/test/render-parity.test.ts`
 * holds the text the hand-written command printed.
 */
/** A thread id argument that falls back to the thread of the agent turn the command runs in. */
const threadArgument = (field: string) => ({ field, env: 'NOTRE_THREAD_ID' })

const runArgument = { field: 'runId', env: 'NOTRE_RUN_ID' }

const backlogItemLine = 'b:{id}\t{status}\t{priority|unless:none|default:-}\t{claim.holder.id|default:-}\t{title}'

/** One tree node, indented by depth, with how it left its parent (`fork@3`, `delegation`, `handoff@12`). */
const treeLine =
  '{depth|map:0=,1=└ ,2=  └ ,3=    └ ,4=      └ ,*=        └ }{thread.id}  {thread.title}[[  ({parent.kind}[[@{parent.seq}]])]]  {messages} msg{thread.archivedAt|present:  archived}'

/** One message after the fork point: who wrote it, then its first text line (tool calls and results have none). */
const diffMessage = {
  each: 'parts',
  where: { field: '_tag', equals: 'Text' },
  take: 1,
  lines: ['  [{seq}] {author.id}: {text|firstLine|head:100}'],
  empty: '  [{seq}] {author.id}: (tool activity)',
}

export const harnessExposures: ReadonlyArray<Exposure> = [
  // What the agents cost, on every channel: the table the palette and the terminal draw, one row per group.
  {
    _tag: 'Tool',
    operation: 'usage.report',
    render: {
      _tag: 'Table',
      rows: 'groups',
      columns: [
        { label: 'GROUP', value: '{key|default:(none)}' },
        { label: 'CALLS', value: '{calls}' },
        { label: 'IN', value: '{inputTokens}' },
        { label: 'OUT', value: '{outputTokens}' },
        { label: 'CACHED', value: '{cachedTokens}' },
        { label: 'COST', value: '{costMicros|dollars}' },
        { label: 'EST', value: '{estimatedCalls|unless:0}' },
      ],
      empty: 'no usage recorded yet; a model call records it (for example `notre chat new "hi"`).',
      after: [{ status: '[[{@count|unless:0} group(s)]]' }],
    },
  },
  // The Usage overview's figures (`notre usage dashboard --from … --to …`): the window against the one before, by group.
  {
    _tag: 'Tool',
    operation: 'usage.dashboard',
    render: {
      _tag: 'Table',
      rows: 'rows',
      columns: [
        { label: 'GROUP', value: '{key|default:(none)}' },
        { label: 'REQUESTS', value: '{requests}' },
        { label: 'FAILED', value: '{failures|unless:0}' },
        { label: 'THREADS', value: '{threads}' },
        { label: 'IN', value: '{inputTokens}' },
        { label: 'CACHED', value: '{cachedTokens}' },
        { label: 'OUT', value: '{outputTokens}' },
        { label: 'COST', value: '{costMicros|dollars}' },
      ],
      empty: 'no model call in this window; a model call records one (for example `notre chat new "hi"`).',
      after: [
        {
          status:
            '{totals.requests} request(s) · {totals.costMicros|dollars}; the previous window: {previous.requests} request(s) · {previous.costMicros|dollars}',
        },
      ],
    },
  },
  // The model-call log (`notre usage requests`): newest first, what each call cost, how long it took and how it ended.
  {
    _tag: 'Tool',
    operation: 'usage.requests',
    render: {
      _tag: 'Table',
      rows: 'requests',
      columns: [
        { label: 'AT', value: '{at|time}' },
        { label: 'MODEL', value: '{model}' },
        { label: 'PURPOSE', value: '{purpose|default:other}' },
        { label: 'IN', value: '{inputTokens}' },
        { label: 'CACHED', value: '{cachedTokens}' },
        { label: 'OUT', value: '{outputTokens}' },
        { label: 'COST', value: '{costMicros|dollars}' },
        { label: 'MS', value: '{durationMs|default:-}' },
        { label: 'TTFT', value: '{ttftMs|default:-}' },
        { label: 'OUTCOME', value: '{outcome}[[ {reason}]]' },
      ],
      empty: 'no model call matches; a model call records one (for example `notre chat new "hi"`).',
      after: [{ status: '{total} call(s): {outcomes.succeeded} succeeded, {outcomes.failed} failed, {outcomes.aborted} aborted' }],
    },
  },
  // The thread meter line's figures (`notre usage thread <id>`): the same read the web draws under the composer.
  {
    _tag: 'Tool',
    operation: 'usage.thread',
    cli: { capabilities: [], positional: [threadArgument('threadId')] },
    render: {
      _tag: 'Text',
      lines: [
        '[[{turns} turn(s) · ]]{steps} step(s) · {tokens} tok[[ · cache hit {cacheHit}%]] · {costMicros|dollars}',
        { status: 'uncached input {uncachedInputTokens} · cached input {cachedInputTokens} · cache write {cacheWriteTokens} · output {outputTokens}' },
      ],
    },
  },
  // Where a thread's time went (`notre usage thread-timing <id>`): the meter line's Thread statistics popover.
  {
    _tag: 'Tool',
    operation: 'usage.threadTiming',
    cli: { capabilities: [], positional: [threadArgument('threadId')] },
    render: {
      _tag: 'Text',
      lines: ['LLM {llmMs|default:?} ms · tools {toolMs|default:?} ms · TTFT {ttftMs|default:?} ms · {tokensPerSecond|default:?} tok/s'],
    },
  },
  // Every account, model and effort a thread ran on (`notre usage thread-routes <id>`): the list under the header's chip.
  {
    _tag: 'Tool',
    operation: 'usage.threadRoutes',
    cli: { capabilities: [], positional: [threadArgument('threadId')] },
    render: {
      _tag: 'Table',
      rows: 'routes',
      columns: [
        { label: 'ACCOUNT', value: '{account|default:-}' },
        { label: 'MODEL', value: '{model}' },
        { label: 'EFFORT', value: '{effort|default:-}' },
        { label: 'TURNS', value: '{turns|default:-}' },
        { label: 'CALLS', value: '{calls}' },
        { label: 'FIRST', value: '{firstAt|time}' },
        { label: 'LAST', value: '{lastAt|time}' },
      ],
      empty: 'no recorded calls for this thread yet; send it a message first.',
    },
  },
  {
    _tag: 'Tool',
    operation: 'decisions.recent',
    cli: { capabilities: [], path: ['decisions'] },
    render: {
      _tag: 'Text',
      lines: [
        {
          each: 'entries',
          lines: ['{at|time}\t{verdict._tag}[[{verdict.reason|guard}: {verdict.reason}]]\t{operationId}\t{contribution}\t{correlationId}'],
          empty: 'no guard verdicts yet; one is recorded whenever a call is asked, deferred or denied, by any notre process on this installation.',
        },
      ],
    },
  },
  // The local trace store (tracing plugin): list, one span tree, and a run joined with its spans, verdicts and usage.
  {
    _tag: 'Tool',
    operation: 'traces.list',
    cli: { capabilities: [] },
    render: {
      _tag: 'Table',
      rows: 'traces',
      columns: [
        { label: 'STARTED', value: '{startedAt|time}' },
        { label: 'MS', value: '{durationMs|fixed:1}' },
        { label: 'SPANS', value: '{spans}' },
        { label: 'ERR', value: '{errors|unless:0}' },
        { label: 'ROOT', value: '{name}' },
        { label: 'RUN', value: '{runId|default:-}' },
        { label: 'TRACE', value: '{traceId}' },
      ],
      empty: 'no stored traces; turn tracing on with `notre plugins enable tracing`, then run something.',
      after: [{ status: '[[{@count|unless:0} trace(s); open one with `notre traces get <trace>`]]' }],
    },
  },
  {
    _tag: 'Tool',
    operation: 'traces.get',
    cli: { capabilities: [], positional: ['traceId'] },
    render: {
      _tag: 'Text',
      lines: [
        'trace {traceId} · {name} · {durationMs|fixed:1} ms · {spans} span(s)[[ · {errors|unless:0} failed]][[ · run {runId}]][[ · plan {planIdentity}]]',
        { each: 'tree', lines: ['{offsetMs|fixed:1|padStart:9} {durationMs|fixed:1|padStart:9} ms  {indent}{name}{status|map:error= ✗,*=}'] },
      ],
    },
  },
  // The same store totalled: which operation is slow and which one fails, one row each, busiest first. No
  // `capabilities`: the answer names the plugin behind every operation, so this command boots the full runtime rather
  // than a narrowed one (a narrowed boot would report `(none)` for every plugin it left out).
  {
    _tag: 'Tool',
    operation: 'analytics.operations',
    cli: {},
    render: {
      _tag: 'Table',
      rows: 'operations',
      columns: [
        { label: 'OPERATION', value: '{operationId}' },
        { label: 'PLUGIN', value: '{plugin|default:(none)}' },
        { label: 'CALLS', value: '{calls}' },
        { label: 'FAIL', value: '{failures|unless:0}' },
        { label: 'RATE', value: '{failureRate|fixed:3}' },
        { label: 'P50 MS', value: '{p50Ms|fixed:1}' },
        { label: 'P95 MS', value: '{p95Ms|fixed:1}' },
      ],
      empty: 'no stored spans; turn tracing on with `notre plugins enable tracing`, then run something.',
      after: [{ status: '[[{@count|unless:0} operation(s) totalled; --since, --plugin and --limit narrow the same rows]]' }],
    },
  },
  {
    _tag: 'Tool',
    operation: 'runs.inspect',
    cli: { capabilities: [], positional: [runArgument] },
    render: {
      _tag: 'Text',
      lines: [
        'run {run.runId} · {run.kind} · {run.state}[[: {run.reason}]][[ · {duration}]][[ · thread {run.threadId}]][[ · plan {run.planIdentity}]]',
        '',
        'timeline',
        {
          each: 'timeline',
          empty: '  (no journal entries)',
          lines: ['  {offset|padStart:8}  {kind|pad:12} {name}  {status}[[ · {duration}]][[ · {attempts|unless:1} attempts]][[  {detail}]]'],
        },
        '',
        'spans',
        {
          each: 'traces',
          empty: '  (no stored traces: enable the tracing plugin before the run)',
          lines: [{ each: 'tree', lines: ['  {offsetMs|fixed:1|padStart:9} {durationMs|fixed:1|padStart:9} ms  {indent}{name}{status|map:error= ✗,*=}'] }],
        },
        '',
        'decisions',
        {
          each: 'decisions',
          empty: '  (no guard verdicts recorded)',
          lines: ['  {at|time}  {verdict._tag|pad:6} {contribution} on {operationId}[[: {verdict.reason}]][[ (approved by {approvedBy})]]'],
        },
        '',
        'usage',
        {
          each: 'usage',
          empty: '  (no usage recorded in the run thread)',
          lines: ['  {key|default:-}  {calls} call(s)  in {inputTokens} out {outputTokens}  {costMicros|dollars}'],
        },
        { each: 'missing', lines: [{ status: 'not joined: {.}' }] },
      ],
    },
  },
  // Background failures that would otherwise only be logged (gap P-3).
  {
    _tag: 'Tool',
    operation: 'health.list',
    cli: { capabilities: [] },
    render: {
      _tag: 'Text',
      lines: [
        {
          each: 'entries',
          empty: 'healthy: no background failure recorded.',
          lines: [
            '{state|map:failing=FAILING,*=recovered} {source} ×{count} since {firstAt|time} (last {lastAt|time})',
            '  {problem}',
            '  fix: {hint}',
            '[[  last error: {lastError|firstLine}]]',
            '  dismiss: notre health dismiss --key "{key}"',
          ],
        },
      ],
    },
  },
  {
    _tag: 'Tool',
    operation: 'health.dismiss',
    cli: { capabilities: [] },
    render: { _tag: 'Text', lines: ['{removed|yes:dismissed}{removed|no:no such entry}'] },
  },
  ...['backlog.update', 'backlog.claim', 'backlog.release'].map((operation): Exposure => ({
    _tag: 'Tool',
    operation,
    complete: { id: { list: 'backlog.list', rows: 'items' } },
    render: { _tag: 'Text', lines: [backlogItemLine] },
  })),
  {
    _tag: 'Internal',
    operation: 'agent.external.account',
    reason: 'agent runtimes report the account of a wrapped official CLI; accounts.status is the exposed read',
  },
  { _tag: 'Tool', operation: 'agent.external.sessions.unposted' },
  { _tag: 'Tool', operation: 'agent.external.sessions.wake' },
  { _tag: 'Internal', operation: 'usage.record', reason: 'model adapters record each call; usage.report is the exposed read' },
  { _tag: 'Internal', operation: 'health.report', reason: 'plugins report their own background failures; health.list is the exposed read' },
]
