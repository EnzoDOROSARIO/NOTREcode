import type { Exposure } from '@notrecode/runtime-contracts/exposure'
import { handoffBrief, handoffList, threadsHandoff } from './contracts.ts'

const threadArgument = [{ field: 'threadId', env: 'NOTRE_THREAD_ID' }]
const targetFlags = { 'to.agent': { name: 'agent', aliases: ['to'] }, 'to.model': 'model' }

/**
 * The thread ids print in full: they are what `notre threads show <thread>`, `notre threads messages <thread>` and the next
 * `notre threads handoff <thread>` take, and a truncation would leave a person holding an id no command accepts.
 */
const handoffLine = '{at|time}\t{mode}\t{sourceThreadId} → {threadId}\t{from.agent|default:-} → {to.agent|default:-}[[ ({to.model})]]\tby {by}'

/**
 * The handoff operations on every channel: agent tools, MCP tools, `notre threads handoff|brief` and `notre handoff list`,
 * web palette actions. `threads.handoff` may start a turn, so it boots the agent capabilities; the reads boot the core.
 */
export const handoffExposures: ReadonlyArray<Exposure> = [
  {
    _tag: 'Tool',
    operation: threadsHandoff.id,
    cli: { path: ['threads', 'handoff'], positional: [...threadArgument, 'to.agent'], flags: targetFlags },
    render: {
      _tag: 'Text',
      lines: [
        '{handoff.mode} handoff {handoff.id|head:8}: {handoff.from.agent|default:-} → {handoff.to.agent|default:-}[[ ({handoff.to.model})]]',
        'thread {handoff.threadId}\tmessage seq {messageSeq}[[\trun {runId}]]',
        { status: '{next}' },
      ],
    },
  },
  {
    _tag: 'Tool',
    operation: handoffBrief.id,
    cli: { path: ['threads', 'brief'], positional: threadArgument, flags: targetFlags, capabilities: [] },
    render: { _tag: 'Text', lines: ['{brief|chomp}', { status: '{bytes} bytes · {recent} recent message(s) · {omitted} left in the source' }] },
  },
  {
    _tag: 'Tool',
    operation: handoffList.id,
    cli: { path: ['handoff', 'list'], positional: threadArgument, capabilities: [] },
    render: {
      _tag: 'Text',
      lines: [
        'owner {owner.agent|default:(none: the default agent)}[[ ({owner.model})]]',
        { each: 'handoffs', lines: [handoffLine], empty: 'no handoffs; `notre threads handoff <thread> --agent <id> --mode summarize` makes one.' },
      ],
    },
  },
]
