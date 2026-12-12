import { type ScreenRow, type ScreenSpec, ScreenSpecs } from '@notrecode/cli-plugin/tui'
import { Schema } from 'effect'
import { AgentRef, Handoff, handoffBrief, handoffList, threadsHandoff } from '../contracts.ts'

/**
 * The Handoff screen (VISION 3.16, the TUI half): what the thread was handed to, and the agents it can go to next.
 * `handoff.list` is the load — the thread's handoffs, newest first, and the owner later turns follow — and `agents.list`
 * is the read beside it, so Tab moves from this thread's handoffs to the runtimes it can be handed to. `b` previews the
 * brief `handoff.brief` would post (the target is the row's, so the preview names the runtime and its model), `h` arms
 * `threads.handoff` and the same key runs it once, and Enter opens the thread a handoff row names. A handoff the screen
 * starts never runs the target on its own: a runtime that is not the default spends that account's subscription, so the
 * person reads the brief and sends the first message. Nothing here archives, deletes or approves anything.
 *
 * Two facts are the screen's own rather than the answer's: the open thread (the answer names the handoffs, never the
 * thread it read them for) and, in the row's data, the thread a handoff row opens.
 */

/** The thread the screen asks for while no thread is open: a uuid-shaped id cannot collide with it. */
const noThread = 'no-thread'

/** The thread these rows are about: `handoff.list` answers handoffs, never the thread they belong to. */
let readFor: string | null = null

/** What a row reads: the thread its keys act on, the target it hands off to, and the thread Enter opens. */
const RowKey = Schema.Struct({
  thread: Schema.String,
  target: Schema.NullOr(AgentRef),
  opens: Schema.NullOr(Schema.String),
})

/** The fields of an agent row that matter here: which runtime, and the model its turns go to. */
const AgentRow = Schema.Struct({ id: Schema.String, description: Schema.String, model: Schema.NullOr(Schema.String) })

const Listed = Schema.Struct({ owner: Schema.NullOr(AgentRef), handoffs: Schema.Array(Handoff) })

const Handed = threadsHandoff.output

const keyOf = (row: ScreenRow) => ScreenSpecs.decode(RowKey, row.data)

const moment = (at: number): string => new Date(at).toISOString().slice(0, 16).replace('T', ' ')

/** An agent and a model as a person reads them: a runtime, the model it answers with, or both. */
const agentText = (ref: AgentRef): string => {
  if (ref.agent === null) return ref.model === null ? 'an agent' : `model ${ref.model}`
  return ref.model === null ? ref.agent : `${ref.agent} (${ref.model})`
}

/**
 * A row's target as `threads.handoff` takes it: an agent, a model, or both, never a field set to null. A handoff row
 * that names neither is one the database wrote before the target was required, and says so instead of handing off.
 */
const targetOf = (ref: AgentRef | null): { readonly agent: string } | { readonly model: string } | { readonly agent: string; readonly model: string } => {
  if (ref === null)
    throw new Error(
      'this thread has no handoff yet: h on an agent below hands it off, or `notre threads handoff <thread> --agent <id> --mode summarize` does the same from the CLI',
    )
  if (ref.agent === null) {
    if (ref.model === null)
      throw new Error('this handoff names no agent and no model: hand off again from the CLI, naming one (`notre threads handoff <thread> --agent <id>`)')
    return { model: ref.model }
  }
  return ref.model === null ? { agent: ref.agent } : { agent: ref.agent, model: ref.model }
}

const handoffRow = (handoff: typeof Handoff.Type): ScreenRow => ({
  key: `handoff:${handoff.id}`,
  label: `⇢ ${handoff.mode} → ${agentText(handoff.to)}`,
  detail: `${moment(handoff.at)} · ⏎ opens it`,
  section: 'this thread',
  data: { thread: readFor ?? noThread, target: handoff.to, opens: handoff.threadId },
})

const ownerRow = (owner: AgentRef): ScreenRow => ({
  key: 'owner',
  label: `◈ goes to ${agentText(owner)}`,
  detail: 'later turns follow it · h hands off again',
  section: 'this thread',
  data: { thread: readFor ?? noThread, target: owner, opens: null },
})

const nothingRow: ScreenRow = {
  key: 'handoff:none',
  label: '○ no handoffs yet',
  detail: '`notre threads handoff <thread>` makes one',
  section: 'this thread',
  data: { thread: readFor ?? noThread, target: null, opens: null },
}

const agentRow = (agent: typeof AgentRow.Type): ScreenRow => ({
  key: `agent:${agent.id}`,
  label: `◆ ${agent.id}`,
  detail: `${agent.model ?? 'its own model'} · h hands off`,
  section: 'hand off to',
  data: { thread: readFor ?? noThread, target: { agent: agent.id, model: null }, opens: null },
})

/** This thread's owner and handoffs newest first, then every agent the thread can go to next. */
const rows = (output: Schema.Json, also?: Schema.Json): ReadonlyArray<ScreenRow> => {
  const { owner, handoffs } = ScreenSpecs.decode(Listed, output)
  const agents = also === undefined ? [] : ScreenSpecs.decode(Schema.Array(AgentRow), also)
  return [...(owner === null ? [] : [ownerRow(owner)]), ...(handoffs.length === 0 ? [nothingRow] : handoffs.map(handoffRow)), ...agents.map(agentRow)]
}

/** The brief in full, under the numbers that say what it left behind: what the next context gets, and what it must read. */
const briefText = (output: Schema.Json): string => {
  const brief = ScreenSpecs.decode(handoffBrief.output, output)
  return [
    `${brief.bytes} bytes · through seq ${brief.throughSeq} · ${brief.recent} recent message(s) · ${brief.omitted} left in the source`,
    '',
    brief.brief,
  ].join('\n')
}

/** What the handoff did, the plugin's own next step, and where the new thread is: one row of this screen, one ⏎ away. */
const handedText = (output: Schema.Json): string => {
  const handed = ScreenSpecs.decode(Handed, output)
  return [
    `${handed.handoff.mode} handoff → ${agentText(handed.handoff.to)}`,
    `thread ${handed.handoff.threadId}`,
    handed.next,
    '⏎ on the new row opens it',
  ].join('\n')
}

/** What the thread was handed to, and the agents it can go to next. */
const handoffScreen: ScreenSpec = {
  id: 'handoff',
  title: 'Handoff',
  slash: 'handoff',
  load: {
    operation: handoffList.id,
    input: context => {
      readFor = context.thread
      return { threadId: context.thread ?? noThread }
    },
  },
  also: { operation: 'agents.list', input: () => ({}) },
  rows,
  open: row => keyOf(row).opens,
  actions: [
    {
      key: 'b',
      label: 'Preview the brief',
      operation: handoffBrief.id,
      input: row => {
        const key = keyOf(row)
        return { threadId: key.thread, to: targetOf(key.target) }
      },
      confirm: false,
      after: 'result',
      format: briefText,
    },
    {
      key: 'h',
      label: 'Hand off',
      operation: threadsHandoff.id,
      input: row => {
        const key = keyOf(row)
        return { threadId: key.thread, to: targetOf(key.target), mode: 'summarize', run: false }
      },
      confirm: true,
      after: 'result',
      format: handedText,
    },
  ],
}

/** The `./tui/handoff` module `notrecode.tui` declares: the TUI loads it the first time `/handoff` opens. */
export default handoffScreen
