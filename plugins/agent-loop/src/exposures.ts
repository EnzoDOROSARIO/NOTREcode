import type { Exposure } from '@notrecode/runtime-contracts/exposure'
import { agentContext } from './context-contracts.ts'
import { agentContextInject } from './context-injection-contracts.ts'
import { agentMode, agentPlanApprove } from './mode-contracts.ts'

/** A thread id argument that falls back to the thread of the agent turn the command runs in. */
const thread = (field: string) => ({ field, env: 'NOTRE_THREAD_ID' })

/**
 * Every command boots the full profile: the prompt needs the tools, instructions and memory plugins, approving a plan
 * starts a turn.
 *
 * The context inspector, plan mode and plan approval on every channel: agent tools, MCP tools, `notre context`,
 * `notre mode`, `notre plan approve` and web palette actions, from these entries. `agent.context` keeps its harness entry; the
 * fields here win.
 */
export const agentLoopExposures: ReadonlyArray<Exposure> = [
  {
    _tag: 'Tool',
    operation: agentContext.id,
    title: 'Context inspector',
    cli: { path: ['context'], aliases: [['agent', 'context']], positional: [thread('threadId')] },
    render: {
      _tag: 'Text',
      lines: [
        '{agent} · {model} · {mode} mode',
        'window  {window.used}/{window.size} tokens ({window.percent}%) · compacts at {window.compactAt}',
        'prefix  {prefix.tokens} tokens frozen · hash {prefix.hash}',
        '[[cache   {cache.hitPercent}% of {cache.inputTokens} prompt tokens served from the provider cache over {cache.calls} calls]]',
        '{cache|missing:cache   no model calls recorded on this thread yet}',
        '[[miss    step {cacheBreak.step} of run {cacheBreak.runId}: the {cacheBreak.section} changed]]',
        '',
        { each: 'breakdown', lines: ['{section|pad:13}{tokens|padStart:8} tokens{percent|padStart:7}%  {prefix|yes:frozen}{prefix|no:grows}'] },
        '',
        '{compaction.wouldRun|yes:compaction runs before the next model call}{compaction.wouldRun|no:compaction not needed yet}{compaction.enabled|no: (disabled)}',
        '[[  would prune {compaction.prune.results|unless:0} old tool results (~{compaction.prune.tokens} tokens)]]',
        '[[  would summarize {compaction.summarize.messages|unless:0} messages through seq {compaction.summarize.throughSeq} (~{compaction.summarize.tokens} tokens)]]',
        { when: '{instructions|count|unless:0}', lines: ['', { each: 'instructions', lines: ['instructions {.}'] }] },
      ],
    },
  },
  {
    _tag: 'Tool',
    operation: agentMode.id,
    title: 'Plan or build mode',
    cli: { path: ['mode'], positional: [thread('threadId'), 'mode'] },
    render: {
      _tag: 'Text',
      lines: [
        '{threadId}\t{mode} mode (was {previous})',
        '{mode|map:plan=read-only: the agent explores and answers with a plan; approve it with `notre plan approve`,*=}',
      ],
    },
  },
  {
    _tag: 'Tool',
    operation: agentPlanApprove.id,
    title: 'Approve plan',
    cli: { path: ['plan', 'approve'], positional: [thread('threadId')] },
    render: {
      _tag: 'Text',
      lines: ['{threadId}\tbuild mode · plan from seq {planSeq} posted as seq {messageSeq}', '[[started run {runId}]]'],
    },
  },
  {
    _tag: 'Internal',
    operation: agentContextInject.id,
    reason: 'only the agent loop invokes it, once per model step; plugins add to it through its finalize phase',
  },
]
