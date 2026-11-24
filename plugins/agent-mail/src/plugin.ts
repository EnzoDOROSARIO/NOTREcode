import { type AgentEvent, agentEvents, agentRun, agentsGet, agentSteer } from '@maocode/agent-loop/contracts'
import { agentsRemoteRun, installationInfo, ResourceIds } from '@maocode/federation/contracts'
import { CurrentInvocation, definePlugin, type Invocation, Kernel, type Participant, whenLoaded, withInvocation, contribute } from '@maocode/kernel'
import { contributeUi } from '@maocode/docklayout/contracts'
import { exposeTools } from '@maocode/mcp/contracts'
import { runsGet, runsList } from '@maocode/runs/contracts'
import { messagesSend, threadsCreate } from '@maocode/threads/contracts'
import { Clock, Deferred, Duration, Effect, Option, PubSub, Schema, Stream } from 'effect'
import {
  agentsMail,
  agentsMailWatch,
  agentsRead,
  agentsSend,
  type Mail,
  MailFailure,
  MailNotFound,
  MailRefused,
  operations,
  type RecipientKind,
} from './contracts.ts'
import { makeStore, type MailFilter, type Store } from './store.ts'

export interface AgentMailOptions {
  /** Hops one conversation may take (a reply, or a mail from a turn a mail woke, is one deeper). Default 6. */
  readonly maxDepth?: number
  /** Mails one sender may send to one address per window, refusals excluded. Default 20 per hour. */
  readonly rateLimit?: { readonly max: number; readonly perSeconds: number }
  /** How long delivery is followed for the `read` state after a wake (the recipient's turn may queue). Default 10 minutes. */
  readonly followMillis?: number
}

const TurnInput = Schema.Struct({ agent: Schema.optionalKey(Schema.String) })
const decodeTurnInput = Schema.decodeUnknownOption(TurnInput)

/** A participant id `agent:<id>` names a configured agent. */
const agentIdOf = (participant: { readonly id: string; readonly kind: string }) =>
  participant.kind === 'agent' && participant.id.startsWith('agent:') ? participant.id.slice('agent:'.length) : undefined

interface Target {
  readonly to: string
  readonly kind: RecipientKind
  readonly ref: string
}

/** `agent:<id>`, `thread:<id>`, `run:<id>`, `human:<id>`, a `mao://…/agent/<name>` resource, or a bare agent id. */
const parseAddress = (address: string): Target => {
  const remote = ResourceIds.parseAny(address)
  if (remote !== undefined && remote.kind === 'agent') return { to: address, kind: 'remote', ref: address }
  const match = /^(agent|thread|run|human):(.+)$/u.exec(address)
  const [, prefix, ref] = match ?? []
  if (prefix === 'thread' || prefix === 'run' || prefix === 'human' || prefix === 'agent') return { to: `${prefix}:${ref}`, kind: prefix, ref: ref ?? '' }
  return { to: `agent:${address}`, kind: 'agent', ref: address }
}

const refused = (reason: MailRefused['reason'], message: string, hint: string, mailId: string | null = null) =>
  new MailRefused({ reason, message, hint, mailId })

const failure = (what: string, hint: string) => (error: { readonly _tag: string; readonly message?: unknown }) =>
  new MailFailure({ message: `${what} failed: ${error._tag}${typeof error.message === 'string' ? `: ${error.message}` : ''}`, hint })

const textOf = (mail: { readonly id: string; readonly from: { readonly id: string }; readonly replyTo: string | null; readonly body: string }) =>
  [
    `Message ${mail.id} from ${mail.from.id}${mail.replyTo === null ? '' : ` (reply to ${mail.replyTo})`}:`,
    '',
    mail.body,
    '',
    `Answer it with agents_send { "replyTo": "${mail.id}", "body": "…" }.`,
  ].join('\n')

/** What the recipient's turn does when the mail lands, so the follower knows which event means "read". */
type Wake =
  | { readonly _tag: 'Steered'; readonly messageId: string; readonly runId: string }
  | { readonly _tag: 'Started'; readonly messageId: string; readonly runId: string }
  | { readonly _tag: 'Posted'; readonly messageId: string }

const isRead = (wake: Wake, event: AgentEvent) => {
  if (wake._tag === 'Steered') return event._tag === 'SteerDelivery' && event.state === 'delivered' && event.messageId === wake.messageId
  if (wake._tag === 'Started') return event._tag === 'StepStarted' && event.runId === wake.runId
  return false
}

/**
 * Agents message each other directly. `agents.send` posts the message to the recipient's thread (a mailbox thread per
 * agent, the thread itself, a run's thread, a person's inbox, or the sender's mailbox thread for a peer's shared agent,
 * whose loop then runs on the peer) and wakes it through the existing primitives: `agent.steer` when the thread has had a
 * turn (its queued → delivered events say when the prompt held the message), `agent.run` when not, `agents.remote.run`
 * for a peer's agent, `notifications.send` for a person. Replies (`replyTo`) go back to the thread the mail came from.
 */
export const agentMailPlugin = (options: AgentMailOptions = {}) =>
  definePlugin({
    id: 'agent-mail',
    version: '0.1.0',
    operations,
    setup: Effect.gen(function* () {
      const store: Store = yield* makeStore
      const maxDepth = options.maxDepth ?? 6
      const rateLimit = options.rateLimit ?? { max: 20, perSeconds: 3_600 }
      const followFor = Duration.millis(options.followMillis ?? 600_000)

      const asMailer = (from: Participant, invocation: Invocation) =>
        withInvocation({ ...invocation, participant: { id: `mail:${from.id}`, kind: 'automation', onBehalfOf: from } })

      /** The agent a thread's last turn ran, and that turn's run id. */
      const lastTurn = (threadId: string) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const [latest] = yield* kernel.invoke(runsList, { kind: 'agent.turn', threadId, limit: 1 }).pipe(Effect.orElseSucceed(() => []))
          if (latest === undefined) return Option.none<{ readonly runId: string; readonly agent: string | undefined }>()
          const detail = yield* Effect.option(kernel.invoke(runsGet, { runId: latest.runId }))
          const agent = Option.getOrUndefined(
            Option.flatMap(detail, run => Option.flatMap(decodeTurnInput(run.input), input => Option.fromUndefinedOr(input.agent))),
          )
          return Option.some({ runId: latest.runId, agent })
        })

      const mailboxFor = (address: string, title: string) =>
        Effect.gen(function* () {
          const existing = yield* store.mailbox(address)
          if (Option.isSome(existing)) return existing.value
          const kernel = yield* Kernel
          const thread = yield* kernel
            .invoke(threadsCreate, { title })
            .pipe(Effect.mapError(failure('threads.create', 'Check the threads plugin, then send again.')))
          return yield* store.saveMailbox({ address, thread: thread.id, at: yield* Clock.currentTimeMillis })
        })

      /** Marks the mail read when the recipient's turn reports its prompt held it; bounded by `followMillis`. */
      const follow = (input: { readonly mailId: string; readonly threadId: string; readonly wake: Deferred.Deferred<Option.Option<Wake>> }) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const watched = kernel.stream(agentEvents, { threadId: input.threadId }).pipe(
            Stream.mapEffect(event =>
              Effect.map(Deferred.await(input.wake), wake =>
                Option.match(wake, {
                  onNone: () => ({ stop: true, read: Option.none<Wake>() }),
                  onSome: value =>
                    event._tag !== 'Lagged' && isRead(value, event) ? { stop: true, read: Option.some(value) } : { stop: false, read: Option.none<Wake>() },
                }),
              ),
            ),
            Stream.takeUntil(step => step.stop),
            Stream.runLast,
            Effect.map(last => Option.flatMap(last, step => step.read)),
          )
          // Nothing to follow when delivery failed or the mail was only posted (no turn will say it was read).
          const nothingToFollow = Effect.flatMap(Deferred.await(input.wake), wake =>
            Option.isNone(wake) || wake.value._tag === 'Posted' ? Effect.succeed(Option.none<Wake>()) : Effect.never,
          )
          const read = Option.flatten(yield* Effect.raceFirst(watched, nothingToFollow).pipe(Effect.timeoutOption(followFor)))
          if (Option.isNone(read)) return
          yield* store.read({ id: input.mailId, runId: 'runId' in read.value ? read.value.runId : null, at: yield* Clock.currentTimeMillis })
        }).pipe(Effect.ignore, Effect.withSpan('agent mail follow', { attributes: { mail: input.mailId } }))

      /** Posts the mail to a thread and wakes its turn; resolves the follower with what to watch for. */
      const deliverToThread = (input: {
        readonly mail: Mail
        readonly threadId: string
        readonly agent: string | undefined
        readonly wake: boolean
        readonly from: Participant
        readonly invocation: Invocation
      }) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const as = asMailer(input.from, input.invocation)
          const text = textOf(input.mail)
          const previous = yield* lastTurn(input.threadId)
          const agent = input.agent ?? Option.getOrUndefined(Option.flatMap(previous, turn => Option.fromUndefinedOr(turn.agent)))
          const signal = yield* Deferred.make<Option.Option<Wake>>()
          // Subscribed before anything is posted, so the event naming the mail cannot be missed.
          if (input.wake) yield* Effect.forkDetach(follow({ mailId: input.mail.id, threadId: input.threadId, wake: signal }), { startImmediately: true })
          const outcome = yield* Effect.gen(function* () {
            if (input.wake && Option.isSome(previous) && (input.agent === undefined || input.agent === previous.value.agent)) {
              const steered = yield* kernel
                .invoke(agentSteer, { runId: previous.value.runId, text, mode: 'next-step' })
                .pipe(as, Effect.mapError(failure('agent.steer', 'Check the agent loop, then send again.')))
              const messageId = steered.messageId ?? ''
              return { messageId, runId: steered.runId, wake: { _tag: 'Steered', messageId, runId: steered.runId } satisfies Wake }
            }
            const message = yield* kernel
              .invoke(messagesSend, {
                thread: input.threadId,
                parts: [
                  { _tag: 'Text', text },
                  { _tag: 'Extension', kind: 'agent-mail', data: { mailId: input.mail.id, from: input.from.id, replyTo: input.mail.replyTo } },
                ],
              })
              .pipe(as, Effect.mapError(failure('messages.send', 'Check that the recipient thread exists and is not archived.')))
            // A thread no agent ever worked in (a person's thread a reply goes back to) only gets the post.
            if (!input.wake || (agent === undefined && Option.isNone(previous)))
              return { messageId: message.id, runId: null, wake: { _tag: 'Posted', messageId: message.id } satisfies Wake }
            const runId = crypto.randomUUID()
            const turn = agent === undefined ? { threadId: input.threadId, runId } : { threadId: input.threadId, runId, agent }
            const started = yield* kernel
              .invoke(agentRun, turn)
              .pipe(as, Effect.mapError(failure('agent.run', 'Check agents.list and the agent loop, then send again.')))
            return { messageId: message.id, runId: started.runId, wake: { _tag: 'Started', messageId: message.id, runId: started.runId } satisfies Wake }
          }).pipe(Effect.tapError(() => Deferred.succeed(signal, Option.none())))
          const delivered = yield* store.delivered({
            id: input.mail.id,
            thread: input.threadId,
            agent: agent ?? null,
            messageId: outcome.messageId,
            runId: outcome.runId,
            at: yield* Clock.currentTimeMillis,
          })
          yield* Deferred.succeed(signal, Option.some(outcome.wake))
          return delivered
        })

      /** A peer's shared agent: the mail lands in this installation's mailbox thread and the agent's loop runs on the peer. */
      const deliverRemote = (input: { readonly mail: Mail; readonly wake: boolean; readonly from: Participant; readonly invocation: Invocation }) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* mailboxFor(input.mail.to, `Mailbox · ${input.mail.to}`.slice(0, 200))
          const message = yield* kernel
            .invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text: textOf(input.mail) }] })
            .pipe(asMailer(input.from, input.invocation), Effect.mapError(failure('messages.send', 'Check the threads plugin, then send again.')))
          const delivered = yield* store.delivered({
            id: input.mail.id,
            thread: threadId,
            agent: input.mail.to,
            messageId: message.id,
            runId: null,
            at: yield* Clock.currentTimeMillis,
          })
          if (!input.wake) return delivered
          const self = yield* kernel
            .invoke(installationInfo, {})
            .pipe(Effect.mapError(failure('installation.info', 'Enable federation (`mao plugins enable federation`) to message a peer’s agent.')))
          const thread = ResourceIds.of({ owner: self.did, thread: threadId })
          // The remote loop answers in the mailbox thread; its reply is forwarded to the sender as an answer.
          yield* Effect.forkDetach(
            Effect.gen(function* () {
              const run = yield* kernel.invoke(agentsRemoteRun, { agent: input.mail.to, thread, wait: true })
              const at = yield* Clock.currentTimeMillis
              if (run.state !== 'completed') return yield* store.failed({ id: input.mail.id, reason: `the remote run ended ${run.state}` })
              yield* store.read({ id: input.mail.id, runId: run.runId, at })
              if (run.reply !== null && input.mail.replyTo === null)
                yield* send(
                  { replyTo: input.mail.id, body: run.reply, wake: true },
                  { id: input.mail.to, kind: 'agent' },
                  { ...input.invocation, scope: { thread: threadId } },
                )
            }).pipe(Effect.ignore, Effect.withSpan('agent mail remote run', { attributes: { mail: input.mail.id } })),
          )
          return delivered
        })

      const deliverHuman = (input: { readonly mail: Mail }) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const id = input.mail.to.slice('human:'.length)
          const base = {
            participant: { id, kind: 'human', installation: null },
            title: `Message from ${input.mail.from.id}`.slice(0, 200),
            body: input.mail.body.slice(0, 2_000),
          }
          const notification = input.mail.fromThread === null ? base : { ...base, thread: input.mail.fromThread }
          yield* kernel
            .invokeEncoded('notifications.send', notification)
            .pipe(Effect.mapError(failure('notifications.send', 'Enable the inbox plugin to message a person.')))
          return yield* store.delivered({ id: input.mail.id, thread: null, agent: null, messageId: null, runId: null, at: yield* Clock.currentTimeMillis })
        })

      /** Where a reply goes: the thread the original came from, else the person's inbox. */
      const replyTarget = (original: Mail): Effect.Effect<Target, MailRefused> => {
        if (original.fromThread !== null) return Effect.succeed({ to: `thread:${original.fromThread}`, kind: 'thread', ref: original.fromThread })
        if (original.from.kind === 'human') return Effect.succeed({ to: `human:${original.from.id}`, kind: 'human', ref: original.from.id })
        return Effect.fail(
          refused(
            'noReplyAddress',
            `message ${original.id} came from ${original.from.id} outside any thread`,
            'Send a new message with `to` instead of replying.',
          ),
        )
      }

      const send = (
        input: typeof agentsSend.input.Type,
        from: Participant,
        invocation: Invocation,
      ): Effect.Effect<Mail, MailRefused | MailNotFound | MailFailure, Kernel> =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const at = yield* Clock.currentTimeMillis
          const original = input.replyTo === undefined ? Option.none<Mail>() : yield* store.get(input.replyTo)
          if (input.replyTo !== undefined && Option.isNone(original))
            return yield* new MailNotFound({ id: input.replyTo, hint: 'List your messages with agents.read to find the id to answer.' })
          const target = input.to !== undefined ? parseAddress(input.to) : Option.isSome(original) ? yield* replyTarget(original.value) : undefined
          if (target === undefined)
            return yield* refused('unknownRecipient', 'a message needs `to` or `replyTo`', 'Pass `to` (agent:<id>, thread:<id>, run:<id>, human:<id>).')

          // Loop guard: a reply is one hop deeper than what it answers; a mail sent from a turn a mail woke, one deeper than that mail.
          const parentDepth = Option.isSome(original) ? original.value.depth : yield* store.depthOfRun(invocation.correlationId)
          const depth = parentDepth + 1
          const recordRefusal = (reason: string) =>
            store.insert({
              id: crypto.randomUUID(),
              from,
              fromThread: invocation.scope.thread ?? null,
              to: target.to,
              toKind: target.kind,
              agent: null,
              body: input.body,
              replyTo: input.replyTo ?? null,
              depth,
              state: 'refused',
              reason,
              at,
            })
          if (depth > maxDepth) {
            const row = yield* recordRefusal(`loop: ${depth} hops exceed ${maxDepth}`)
            return yield* refused(
              'loop',
              `this conversation reached ${depth} hops (limit ${maxDepth}): a message loop between agents is likely`,
              'Stop messaging and end your turn with an answer for the person; raise plugins.builtin.agent-mail.config.maxDepth if the exchange is meant to go on.',
              row.id,
            )
          }
          const sent = yield* store.sentSince({ from: from.id, to: target.to, since: at - rateLimit.perSeconds * 1_000 })
          if (sent >= rateLimit.max) {
            const row = yield* recordRefusal(`rate limit: ${sent} messages to ${target.to} in ${rateLimit.perSeconds}s`)
            return yield* refused(
              'rateLimited',
              `${from.id} sent ${sent} messages to ${target.to} in the last ${rateLimit.perSeconds} seconds (limit ${rateLimit.max})`,
              'Wait for an answer before sending more, or raise plugins.builtin.agent-mail.config.rateLimit.',
              row.id,
            )
          }

          // The recipient: its thread and agent.
          const resolved = yield* Effect.gen(function* () {
            if (target.kind === 'agent') {
              const known = yield* Effect.option(kernel.invoke(agentsGet, { id: target.ref }))
              if (Option.isNone(known))
                return yield* refused(
                  'unknownRecipient',
                  `no agent ${target.ref} here`,
                  'List agents with agents.list (mao agents list), or address a thread with thread:<id>.',
                )
              return { thread: Option.some(yield* mailboxFor(target.to, `Mailbox · ${target.ref}`.slice(0, 200))), agent: target.ref }
            }
            if (target.kind === 'run') {
              const run = yield* kernel
                .invoke(runsGet, { runId: target.ref })
                .pipe(
                  Effect.mapError(() =>
                    refused('unknownRecipient', `no run ${target.ref}`, 'List runs with runs.list, or address the thread with thread:<id>.'),
                  ),
                )
              if (run.threadId === null) return yield* refused('unknownRecipient', `run ${target.ref} has no thread`, 'Address an agent or a thread instead.')
              return {
                thread: Option.some(run.threadId),
                agent: Option.getOrUndefined(Option.flatMap(decodeTurnInput(run.input), turn => Option.fromUndefinedOr(turn.agent))),
              }
            }
            if (target.kind === 'thread') return { thread: Option.some(target.ref), agent: undefined }
            return { thread: Option.none<string>(), agent: undefined }
          })

          const queued = yield* store.insert({
            id: crypto.randomUUID(),
            from,
            fromThread: invocation.scope.thread ?? null,
            to: target.to,
            toKind: target.kind,
            agent: resolved.agent ?? null,
            body: input.body,
            replyTo: input.replyTo ?? null,
            depth,
            state: 'queued',
            reason: null,
            at,
          })
          const wake = input.wake ?? true
          const delivered = yield* (
            target.kind === 'remote'
              ? deliverRemote({ mail: queued, wake, from, invocation })
              : target.kind === 'human'
                ? deliverHuman({ mail: queued })
                : deliverToThread({ mail: queued, threadId: Option.getOrElse(resolved.thread, () => ''), agent: resolved.agent, wake, from, invocation })
          ).pipe(Effect.tapError(error => store.failed({ id: queued.id, reason: `${error._tag}: ${error.message} — ${error.hint}` })))
          if (Option.isSome(original)) yield* store.answered({ id: original.value.id, answerId: queued.id, at: yield* Clock.currentTimeMillis })
          return delivered
        }).pipe(Effect.withSpan('agent mail send', { attributes: { reply: input.replyTo !== undefined } }))

      const readBox = (input: typeof agentsRead.input.Type) =>
        Effect.gen(function* () {
          const invocation = yield* CurrentInvocation
          const participant = invocation.participant
          const agent = agentIdOf(participant)
          const box = input.box ?? 'in'
          const incoming: MailFilter['any'] = [
            ...(agent === undefined ? [] : [{ column: 'agent' as const, value: agent }]),
            ...(invocation.scope.thread === undefined ? [] : [{ column: 'thread' as const, value: invocation.scope.thread }]),
            { column: 'to_address', value: participant.kind === 'human' ? `human:${participant.id}` : `agent:${agent ?? participant.id}` },
          ]
          const outgoing: MailFilter['any'] = [{ column: 'from_id', value: participant.id }]
          // A person sees every message of the installation with `all`; an agent only its own.
          const everything = participant.kind === 'human' ? [] : [...incoming, ...outgoing]
          const any = { in: incoming, out: outgoing, all: everything }[box]
          return yield* store.list({ any, thread: input.thread, state: input.state, limit: input.limit ?? 50 })
        })

      const exposures = exposeTools({
        name: 'agent-mail',
        entries: [
          {
            _tag: 'Tool',
            operation: agentsSend.id,
            cli: { positional: ['to'] },
            render: { _tag: 'Text', lines: ['message {id} to {to}: {state}[[ ({reason})]]', '[[thread {thread}]]'] },
          },
          {
            _tag: 'Tool',
            operation: agentsRead.id,
            cli: { capabilities: [] },
            render: {
              _tag: 'Text',
              lines: [{ each: '', lines: ['{id}\t{state}\t{from.id} → {to}\t{body}'], empty: 'no messages.' }],
            },
          },
          {
            _tag: 'Tool',
            operation: agentsMail.id,
            cli: { capabilities: [], positional: ['id'] },
            render: {
              _tag: 'Text',
              lines: [
                'message {id} from {from.id} to {to}: {state}[[ ({reason})]]',
                'queued {createdAt|time}[[, delivered {deliveredAt|time}]][[, read {readAt|time}]][[, answered {answeredAt|time} by {answerId}]]',
                '{body}',
              ],
            },
          },
          {
            _tag: 'Internal',
            operation: agentsMailWatch.id,
            reason: 'A live subscription for UIs and tests (served through server.expose); agents and scripts read agents.mail.',
          },
        ],
      })

      return [
        contribute(agentsSend).impl({
          name: 'agent-mail',
          run: input =>
            Effect.gen(function* () {
              const invocation = yield* CurrentInvocation
              return yield* send(input, invocation.participant, invocation)
            }),
        }),
        contribute(agentsRead).impl({ name: 'agent-mail', run: readBox }),
        contribute(agentsMail).impl({
          name: 'agent-mail',
          run: input =>
            Effect.flatMap(store.get(input.id), mail =>
              Option.match(mail, {
                onNone: () => Effect.fail(new MailNotFound({ id: input.id, hint: 'List messages with agents.read.' })),
                onSome: Effect.succeed,
              }),
            ),
        }),
        contribute(agentsMailWatch).impl({
          name: 'agent-mail',
          run: input =>
            Stream.unwrap(
              Effect.gen(function* () {
                // Subscribed before the snapshot is read, so a change between the two is not lost (it may repeat).
                const subscription = yield* PubSub.subscribe(store.changes)
                const current = input.id === undefined ? Option.none<Mail>() : yield* store.get(input.id)
                const wanted = (mail: Mail) =>
                  (input.id === undefined || mail.id === input.id) &&
                  (input.thread === undefined || mail.thread === input.thread || mail.fromThread === input.thread)
                return Stream.concat(Stream.fromIterable(Option.toArray(current)), Stream.fromSubscription(subscription)).pipe(Stream.filter(wanted))
              }),
            ),
        }),
        whenLoaded(exposures),
        // A dockable panel (sandboxed frame): it reads through the same operations, nothing else.
        contributeUi({
          plugin: 'agent-mail',
          entries: [
            {
              _tag: 'PanelKind',
              plugin: 'agent-mail',
              id: 'agent-mail.messages',
              title: 'Agent messages',
              icon: 'mail',
              multiple: false,
              source: { _tag: 'Frame', path: 'ui/messages.html' },
            },
          ],
        }),
      ]
    }),
  })

export type AgentMailPlugin = ReturnType<typeof agentMailPlugin>
