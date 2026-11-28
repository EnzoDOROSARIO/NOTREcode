import type { Exposure } from '@maocode/mcp/contracts'
import {
  envelopesCreate,
  envelopesGet,
  envelopesList,
  envelopesRevoke,
  reviewsAccept,
  reviewsComment,
  reviewsGet,
  reviewsList,
  reviewsReject,
  reviewsRequestChanges,
  reviewsSubmit,
} from './contracts.ts'
import { reviewsThreadComment, reviewsThreadDiff } from './thread-diff.ts'

/** A decision's result: the review, and what integrating did (its note, else whether the base moved). */
const decided =
  '{id}\t{status}[[{integration|guard}\t]]{integration.note}[[{integration|guard}{integration.note|missing:1|guard}{integration.baseAdvanced|yes:integrated}]]'

/**
 * Review gates as tools, and how `mao review …` shows them: the singular `review` group is the name people know, the
 * operation ids (`mao reviews get`) stay aliases. `review list` (pending by default) and `review comment` (`file:line`)
 * stay hand-written commands: a default status and a `file:line` argument are spellings `cli` cannot express.
 */
export const reviewExposures: ReadonlyArray<Exposure> = [
  { _tag: 'Tool', operation: reviewsList.id },
  {
    _tag: 'Tool',
    operation: reviewsGet.id,
    cli: { capabilities: [], path: ['review', 'show'], aliases: [['reviews', 'get']] },
    render: {
      _tag: 'Text',
      lines: [
        'review {id}  {status}  ({mode}, round {round})',
        'run {runId}  thread {threadId}  agent {agent}',
        '',
        '{summary|default:(no summary)}',
        '',
        {
          when: '{commands|count|unless:0}',
          lines: ['commands:', { each: 'commands', lines: ['  {isTest|yes:test }{isTest|no:     }{exitCode|default:?}\t{command}'] }, ''],
        },
        'changes ({changes.source}{changes.truncated|yes:, truncated}): {changes.files|count} files',
        {
          each: 'changes.files',
          lines: [
            '{status}\t[[{oldPath} → ]]{path}\t+{additions} -{deletions}',
            {
              each: 'hunks',
              lines: ['  {header}', { each: 'lines', lines: ['  {newLine|padStart:4} {oldLine|padStart:4} {kind|map:add=+,delete=-,*= }{text}'] }],
            },
          ],
        },
        {
          when: '{comments|count|unless:0}',
          lines: [
            '',
            'comments:',
            { each: 'comments', lines: ['  {file}:{line}{side|map:old= (old),*=}\t{author}\t{delivered|yes:sent}{delivered|no:pending}\t{body}'] },
          ],
        },
        { when: '{agentVerdict|present:1}', lines: ['', 'reviewer {agentVerdict.by}: {agentVerdict.decision} — {agentVerdict.summary}'] },
        { when: '{decidedBy|present:1}', lines: ['', 'decided by {decidedBy}[[: {note}]]'] },
        {
          when: '{integration|present:1}',
          lines: ['integration: {integration.baseAdvanced|yes:base advanced}{integration.baseAdvanced|no:base not moved}[[ — {integration.note}]]'],
        },
        {
          when: '{status|map:pending=1,reviewing=1,*=}',
          lines: ['', 'next: mao review accept {id} [--integrate] | mao review changes {id} --text … | mao review reject {id}'],
        },
      ],
    },
  },
  {
    _tag: 'Tool',
    operation: reviewsAccept.id,
    cli: { path: ['review', 'accept'], aliases: [['reviews', 'accept']] },
    render: { _tag: 'Text', lines: [decided] },
  },
  {
    _tag: 'Tool',
    operation: reviewsRequestChanges.id,
    cli: { path: ['review', 'changes'], aliases: [['reviews', 'request-changes']] },
    render: { _tag: 'Text', lines: [decided] },
  },
  {
    _tag: 'Tool',
    operation: reviewsReject.id,
    cli: { path: ['review', 'reject'], aliases: [['reviews', 'reject']] },
    render: { _tag: 'Text', lines: [decided] },
  },
  { _tag: 'Tool', operation: reviewsComment.id },
  { _tag: 'Tool', operation: reviewsSubmit.id },
  {
    _tag: 'Tool',
    operation: reviewsThreadDiff.id,
    // `threads diff` already compares two threads' message branches (`threads.diff`), so the change set reads as what it
    // returns: the thread's changes, with the review group's spelling as the alias.
    cli: {
      // The change set lives in the thread workspace: the one-shot command boots workspace-jj to read it.
      capabilities: ['workspace'],
      path: ['threads', 'changes'],
      positional: [{ field: 'threadId', env: 'MAO_THREAD_ID' }],
      flags: { threadId: 'thread' },
      aliases: [
        ['review', 'diff'],
        ['reviews', 'thread-diff'],
      ],
    },
    render: {
      _tag: 'Text',
      lines: [
        'thread {threadId}\t{source|map:jj=workspace,none=no workspace}\tbase {base|default:none}\t{stats.files} files\t+{stats.additions} -{stats.deletions}{truncated|yes:\t(truncated)}',
        { when: '{stats.binary|unless:0}', lines: ['binary files: {stats.binary}'] },
        { when: '{note}', lines: ['note: {note}'] },
        {
          each: 'files',
          lines: ['{status|map:added=A,modified=M,deleted=D,renamed=R}\t[[{oldPath} → ]]{path}\t+{additions} -{deletions}{binary|yes:\tbinary}'],
        },
        {
          when: '{comments|count|unless:0}',
          lines: [
            '',
            'comments:',
            { each: 'comments', lines: ['  {file}:{line}{side|map:old= (old),*=}\t{author}\t{delivered|yes:sent}{delivered|no:pending}\t{body}'] },
          ],
        },
        { when: '{repos|count|unless:0}', lines: ['', 'repos:', { each: 'repos', lines: ['  {name}\tbase {base}'] }] },
      ],
    },
  },
  {
    _tag: 'Tool',
    operation: reviewsThreadComment.id,
    render: { _tag: 'Text', lines: ['{file}:{line}{side|map:old= (old),*=}\t{delivered|yes:sent}{delivered|no:pending}\t{body}'] },
  },
]

const envelopeLine =
  '{id}\t[[{revokedAt|missing:1|guard}until {expiresAt|time}]]{revokedAt|present:revoked}\t{scope.operations|join:,}\t{scope.paths|join:,|default:any path}\t{uses|count}[[/{scope.maxCalls}]] uses\t[[{runId|missing:1|guard}thread {threadId}]][[run {runId}]]'

/**
 * Approval envelopes as tools; `envelopes list` stays hand-written (its `--all` inverts `active`, which `cli` cannot spell).
 * `envelopes create` is the generated command: one `--op` per scope entry, `--for` for how long it lasts.
 */
export const envelopeExposures: ReadonlyArray<Exposure> = [
  {
    _tag: 'Tool',
    operation: envelopesCreate.id,
    cli: {
      capabilities: [],
      path: ['envelopes', 'create'],
      positional: [],
      flags: {
        threadId: 'thread',
        runId: 'run',
        maxDuration: 'for',
        'scope.operations': 'op',
        'scope.paths': 'path',
        'scope.commands': 'command',
        'scope.maxCalls': 'max-calls',
        'scope.budget': 'budget',
      },
    },
    render: { _tag: 'Text', lines: [envelopeLine] },
  },
  {
    _tag: 'Tool',
    operation: envelopesGet.id,
    cli: { capabilities: [], path: ['envelopes', 'show'], aliases: [['envelopes', 'get']] },
    render: {
      _tag: 'Text',
      lines: [`${envelopeLine}\tapproved by {approvedBy}`, { each: 'uses', lines: ['  {at|time}\t{operationId}\trun {runId}'] }],
    },
  },
  { _tag: 'Tool', operation: envelopesList.id },
  { _tag: 'Tool', operation: envelopesRevoke.id, cli: { capabilities: [] }, render: { _tag: 'Text', lines: [envelopeLine] } },
]
