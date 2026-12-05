import { contribute, CurrentInvocation, definePlugin, type Invocation, KernelHandle, whenLoaded, withInvocation } from '@maocode/kernel'
import { agentRun, agentsList } from '@maocode/agent-loop/contracts'
import { exposeTools } from '@maocode/mcp/contracts'
import { modelsList } from '@maocode/models/contracts'
import { migrate } from '@maocode/storage'
import { type Message, messagesSend, ModelChanges, threadsCreate, threadsGet } from '@maocode/threads/contracts'
import { Cause, Clock, Duration, Effect, Queue, Ref, Stream } from 'effect'
import { SqlClient } from 'effect/sql'
import {
  type ChatAdapter,
  ChatBridgeRefused,
  ChatBridgeStorageFailed,
  type ChatBinding,
  chatBridgeBind,
  chatBridgeBindings,
  chatBridgeMove,
  chatBridgePause,
  chatBridgeResume,
  chatBridgeRoute,
  type ChatPause,
  type ChatCommand,
  chatBridgeServe,
  type ChatInbound,
  chatInboundExtension,
  chatBridgeStatus,
  chatBridgeUnbind,
  operations,
} from './contracts.ts'
import { ChatPauses } from './pause.ts'
import { makeBridgeStore, migrations } from './store.ts'

export interface ChatBridgeOptions {
  /** The platform mirrors open on; `unconfiguredAdapter` when the installation named none. */
  readonly adapter: ChatAdapter
  /**
   * Who may start a turn from a mirrored thread and set its route (`chat-bridge.prompters`): `owner` (default, the
   * accounts that own the bot), `all`, or a list of chat user ids. Anyone else's message stays a plain message.
   */
  readonly prompters?: 'owner' | 'all' | ReadonlyArray<string>
  /** Which channels' mirrors may start turns (`chat-bridge.promptChannels`): `all` bound ones (default), or a list. */
  readonly promptChannels?: 'all' | ReadonlyArray<string>
}

const efforts = ['low', 'medium', 'high'] as const

/** The `agent.run` input an owner's chat message starts: only the route parts the thread set, the rest its default. */
interface OwnerTurn {
  threadId: string
  model?: string
  agent?: string
  reasoningEffort?: (typeof efforts)[number]
}

/** The ids a person types for a model: `provider/name`, as `agent.run` and `mao models list` take them. */
const modelIdOf = (model: { readonly id: string; readonly provider: string }) => (model.id.includes('/') ? model.id : `${model.provider}/${model.id}`)

/** At most this many choices while typing: Discord shows 25. */
const maxChoices = 25

/** Who wrote what the bridge adds from chat: one bot participant, so nothing a chat user writes passes for a person here. */
const bridgeParticipant = { id: 'chat-bridge', kind: 'bot' } as const

const platformName = (platform: string) => `${platform.slice(0, 1).toUpperCase()}${platform.slice(1)}`

const textOf = (message: Message) =>
  message.parts
    .flatMap(part => (part._tag === 'Text' ? [part.text] : []))
    .join('\n')
    .trim()

const labelOf = (message: Message) => {
  if (message.author.kind !== 'agent') return message.author.id
  const profile = message.author.id.replace(/^agent:/u, '')
  const model = ModelChanges.currentOf([message])
  return model === null ? `🤖 ${profile}` : `🤖 ${profile} · ${model.model}`
}

/**
 * The chat bridge, first slice (plans/work/chat-bots.md): mirror one maocode thread into one thread of a configured chat
 * channel. Every text message posted in the maocode thread — the owner's, the agent's — is posted there; what people
 * write there is added to the maocode thread as a `chat-bridge` bot message with its author's chat name. A chat reply
 * never starts a turn and carries no rights: running the agent, approving and steering stay the owner's, in maocode.
 * Both directions are claimed per message, so a Gateway replay or a second observer relays once.
 */
export const chatBridgePlugin = (options: ChatBridgeOptions) =>
  definePlugin({
    id: 'chat-bridge',
    version: '0.1.0',
    operations,
    setup: Effect.gen(function* () {
      yield* migrate({ plugin: 'chat-bridge', migrations })
      const store = makeBridgeStore(yield* SqlClient.SqlClient)
      const handle = yield* KernelHandle
      const adapter = options.adapter
      const where = platformName(adapter.platform)
      const prompters = options.prompters ?? 'owner'
      const promptChannels = options.promptChannels ?? 'all'
      /** Whether this author may start a turn, or set the route, in this channel. */
      const mayPrompt = (authorId: string, channel: string) =>
        Effect.gen(function* () {
          if (promptChannels !== 'all' && !promptChannels.includes(channel)) return false
          if (prompters === 'all') return true
          if (prompters === 'owner') return (yield* adapter.owners).includes(authorId)
          return prompters.includes(authorId)
        })

      /** The pauses that still hold now. */
      const pausesNow = Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        return (yield* store.pauses).filter(pause => ChatPauses.holds(pause, now))
      })
      /** Whether a pause holds this mirror's answers. */
      const isPaused = (binding: Pick<ChatBinding, 'thread' | 'channel'>) =>
        Effect.map(pausesNow, pauses => pauses.some(pause => ChatPauses.covers(pause, binding)))
      /** Wakes the timer that ends pauses on their own when one is added or ended. */
      const pausesChanged = yield* Queue.sliding<void>(1)
      /**
       * Pauses this process ended in the last minute, with when: a message maocode wrote while one held still stays in
       * maocode when the detached observer reaches it after the resume.
       */
      const recentlyEnded = yield* Ref.make<ReadonlyArray<{ readonly pause: ChatPause; readonly endedAt: number }>>([])
      /** Whether a pause held this mirror's answers at `at`, the time a maocode message was written. */
      const wasPaused = (binding: ChatBinding, at: number) =>
        Effect.gen(function* () {
          const during = (pause: ChatPause, end: number | null) => ChatPauses.covers(pause, binding) && pause.pausedAt <= at && (end === null || at < end)
          if ((yield* store.pauses).some(pause => during(pause, pause.until))) return true
          return (yield* Ref.get(recentlyEnded)).some(ended => during(ended.pause, Math.min(ended.endedAt, ended.pause.until ?? ended.endedAt)))
        })
      /** One line in each of these mirrors; a mirror chat refuses is logged, the others are still told. */
      const tell = (bindings: ReadonlyArray<ChatBinding>, text: string) =>
        Effect.forEach(
          bindings,
          binding =>
            adapter
              .post({ place: binding.place, text })
              .pipe(Effect.catchTag('ChatAdapterFailed', error => Effect.logWarning(`a pause line was not posted: ${error.message}`))),
          { discard: true },
        )

      /**
       * End one pause, once: the mirrors it covered and no other pause still holds are told who resumed them (or that its
       * time ran out). The answer is the mirrors told.
       */
      const endPause = (pause: ChatPause, resumedBy: string | null) =>
        Effect.gen(function* () {
          if (!(yield* store.resume(pause.scope, pause.target))) return []
          const endedAt = yield* Clock.currentTimeMillis
          yield* Ref.update(recentlyEnded, ended => [...ended.filter(each => each.endedAt > endedAt - 60_000), { pause, endedAt }])
          yield* Queue.offer(pausesChanged, undefined)
          const remaining = yield* pausesNow
          const freed = (yield* store.all).filter(binding => ChatPauses.covers(pause, binding) && !remaining.some(other => ChatPauses.covers(other, binding)))
          yield* tell(freed, ChatPauses.resumedLine(pause, resumedBy))
          return freed
        })

      /** Ends every pause whose time ran out, then waits for the next end time or a change; run by `chatBridge.serve` only. */
      const pauseTimer = Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        const pauses = yield* store.pauses
        yield* Effect.forEach(
          pauses.filter(pause => !ChatPauses.holds(pause, now)),
          pause => endPause(pause, null),
          { discard: true },
        )
        const next = Math.min(...pauses.flatMap(pause => (pause.until !== null && pause.until > now ? [pause.until] : [])))
        yield* Number.isFinite(next) ? Effect.raceFirst(Queue.take(pausesChanged), Effect.sleep(Duration.millis(next - now))) : Queue.take(pausesChanged)
      }).pipe(
        Effect.catchCause(cause => Effect.logWarning(`the chat pause timer failed: ${Cause.pretty(cause)}`)),
        Effect.forever,
      )

      /** Posts leave in the order maocode wrote them, one at a time, outside the `messages.send` that caused them. */
      const outbound = yield* Queue.unbounded<{ readonly binding: ChatBinding; readonly message: Message }>()
      const relayOut = (input: { readonly binding: ChatBinding; readonly message: Message }) =>
        Effect.gen(function* () {
          const text = textOf(input.message)
          if (text === '') return
          if (!(yield* store.claim(`out:${input.message.id}`, yield* Clock.currentTimeMillis))) return
          // A binding ended while the message waited: nothing more is posted.
          const current = yield* store.byThread(input.binding.thread)
          if (current === undefined) return
          // A paused mirror posts nothing: what maocode writes meanwhile stays in maocode.
          if ((yield* isPaused(current)) || (yield* wasPaused(current, input.message.at))) return
          yield* adapter.post({ place: input.binding.place, text: `**${labelOf(input.message)}**\n${text}` })
        }).pipe(Effect.catchCause(cause => Effect.logWarning(`a message was not mirrored to ${where}: ${Cause.pretty(cause)}`)))
      yield* Queue.take(outbound).pipe(Effect.flatMap(relayOut), Effect.forever, Effect.forkScoped)

      const mirrorOut = whenLoaded(
        contribute(messagesSend).observe({
          name: 'chat-mirror-out',
          tap: event => {
            if (event._tag !== 'Succeeded' || event.output.author.id === bridgeParticipant.id) return Effect.void
            const message = event.output
            return store.byThread(message.thread).pipe(
              Effect.flatMap(binding => (binding === undefined ? Effect.void : Queue.offer(outbound, { binding, message }))),
              Effect.catchCause(cause => Effect.logWarning(`a message was not queued for ${where}: ${Cause.pretty(cause)}`)),
              Effect.asVoid,
            )
          },
        }),
      )

      /** Open a chat thread for a maocode thread, record the mirror and post its header. */
      const openMirror = (input: {
        readonly thread: string
        readonly title: string
        readonly name: string
        readonly createdBy: string
        readonly channel?: string | undefined
        readonly guild?: string | undefined
        readonly fromMessage?: string | undefined
      }) =>
        Effect.gen(function* () {
          const opened = yield* adapter.openThread({ name: input.name, channel: input.channel, guild: input.guild, fromMessage: input.fromMessage })
          const binding: ChatBinding = {
            thread: input.thread,
            platform: adapter.platform,
            place: opened.place,
            channel: opened.channel,
            guild: opened.guild,
            url: opened.url,
            name: input.name,
            createdBy: input.createdBy,
            createdAt: yield* Clock.currentTimeMillis,
            route: { model: null, effort: null, agent: null },
          }
          yield* store.insert(binding)
          yield* adapter.post({
            place: binding.place,
            text: `Mirroring the maocode thread “${input.title}”. Replies here are added to it; only the people this installation lets prompt start the agent.`,
          })
          return binding
        })

      /** The channels a top-level post may open a mirror in: the configured one, and every channel a mirror lives in. */
      const boundChannels = Effect.gen(function* () {
        const configured = (yield* adapter.connection).channel
        const channels = new Set((yield* store.all).map(binding => binding.channel))
        if (configured !== null) channels.add(configured)
        return channels
      })

      /**
       * A top-level post in a bound channel from someone allowed to prompt there: a new maocode thread on this server, its
       * chat thread started from that post. Anything else at the top level is not the bridge's.
       */
      const mirrorFromPost = (inbound: ChatInbound, text: string) =>
        Effect.gen(function* () {
          if (!(yield* boundChannels).has(inbound.place)) return undefined
          // A paused channel opens no mirror: opening one is an answer.
          if (yield* isPaused({ thread: '', channel: inbound.place })) return undefined
          if (!(yield* mayPrompt(inbound.authorId, inbound.place))) return undefined
          if (!(yield* store.claim(`in:${adapter.platform}:${inbound.id}`, yield* Clock.currentTimeMillis))) return undefined
          const kernel = yield* handle.ready
          const title = (text.split('\n')[0] ?? text).slice(0, 80)
          const thread = yield* kernel
            .invoke(threadsCreate, { title })
            .pipe(withInvocation({ participant: bridgeParticipant, scope: {}, correlationId: `chat:${inbound.id}` }))
          return yield* openMirror({
            thread: thread.id,
            title,
            name: title,
            createdBy: bridgeParticipant.id,
            channel: inbound.place,
            guild: inbound.guild,
            fromMessage: inbound.id,
          })
        })

      /** A person's chat message, added to the mirrored thread once; a place nobody bound is ignored. */
      const relayIn = (inbound: ChatInbound) =>
        Effect.gen(function* () {
          const text = inbound.text.trim()
          if (text === '') return
          const mirrored = yield* store.byPlace(inbound.place)
          if (mirrored !== undefined && !(yield* store.claim(`in:${adapter.platform}:${inbound.id}`, yield* Clock.currentTimeMillis))) return
          const binding = mirrored ?? (yield* mirrorFromPost(inbound, text))
          if (binding === undefined) return
          const kernel = yield* handle.ready
          const invocation: Invocation = { participant: bridgeParticipant, scope: { thread: binding.thread }, correlationId: `chat:${inbound.id}` }
          yield* kernel
            .invoke(messagesSend, {
              thread: binding.thread,
              parts: [
                { _tag: 'Text', text: `${inbound.authorName} (${where}): ${text}` },
                {
                  _tag: 'Extension',
                  kind: chatInboundExtension,
                  data: { platform: adapter.platform, place: inbound.place, messageId: inbound.id, authorId: inbound.authorId, authorName: inbound.authorName },
                },
              ],
            })
            .pipe(withInvocation(invocation))
          if (yield* isPaused(binding)) return
          if (!(yield* mayPrompt(inbound.authorId, binding.channel))) return
          // Someone allowed to prompt, speaking from chat: start the turn they asked for, on the route the thread's slash commands set.
          const run: OwnerTurn = { threadId: binding.thread }
          if (binding.route.model !== null) run.model = binding.route.model
          if (binding.route.agent !== null) run.agent = binding.route.agent
          if (binding.route.effort !== null) run.reasoningEffort = binding.route.effort
          yield* kernel.invoke(agentRun, run).pipe(
            withInvocation(invocation),
            // Say why in the thread the owner is typing in, with the repair the refusal carries.
            Effect.catch(error =>
              adapter.post({ place: binding.place, text: `No turn started: ${'hint' in error ? error.hint : error._tag}` }).pipe(Effect.ignore),
            ),
          )
        }).pipe(Effect.catchCause(cause => Effect.logWarning(`a ${where} message was not added to its thread: ${Cause.pretty(cause)}`)))

      /** The model and profile ids a route may name, read from their operations each time. */
      const routeChoices = Effect.gen(function* () {
        const kernel = yield* handle.ready
        const models = yield* kernel.invoke(modelsList, {}).pipe(Effect.orElseSucceed(() => []))
        const agents = yield* kernel.invoke(agentsList, {}).pipe(Effect.orElseSucceed(() => []))
        return {
          model: models.filter(model => model.available).map(modelIdOf),
          profile: agents.map(agent => agent.id),
          effort: Array.from<string>(efforts),
        }
      })

      /** One route change, checked against the choices; the refusal names them. */
      const changeRoute = (input: { readonly thread: string; readonly model?: string; readonly effort?: string; readonly agent?: string }) =>
        Effect.gen(function* () {
          const binding = yield* store.byThread(input.thread)
          if (binding === undefined)
            return yield* new ChatBridgeRefused({
              message: `thread ${input.thread} is not mirrored`,
              hint: 'Mirror it first with `mao chat-bridge bind --thread <id>`.',
            })
          const choices = yield* routeChoices
          const pick = <K extends 'model' | 'profile' | 'effort'>(kind: K, value: string | undefined, current: string | null) => {
            if (value === undefined) return Effect.succeed(current)
            if (value === '') return Effect.succeed(null)
            if (choices[kind].includes(value)) return Effect.succeed(value)
            return Effect.fail(
              new ChatBridgeRefused({ message: `${value} is not a ${kind} here`, hint: `Pick one of: ${choices[kind].join(', ') || 'none configured'}.` }),
            )
          }
          const model = yield* pick('model', input.model, binding.route.model)
          const agent = yield* pick('profile', input.agent, binding.route.agent)
          const effortValue = yield* pick('effort', input.effort, binding.route.effort)
          const effort = efforts.find(each => each === effortValue) ?? null
          const route = { model, effort, agent }
          yield* store.setRoute(input.thread, route)
          return { ...binding, route }
        })

      const fieldOf = { model: 'model', effort: 'effort', profile: 'agent' } as const

      /** A slash command: only someone allowed to prompt sets the route; anyone sees the choices while typing. */
      const answerCommand = (command: ChatCommand) =>
        Effect.gen(function* () {
          if (command.kind === 'suggest') {
            const choices = (yield* routeChoices)[command.name]
            const typed = command.value.toLowerCase()
            return { _tag: 'Choices', choices: choices.filter(choice => choice.toLowerCase().includes(typed)).slice(0, maxChoices) } as const
          }
          const binding = yield* store.byPlace(command.place)
          if (binding === undefined) return { _tag: 'Reply', text: 'This thread is not mirrored from maocode.' } as const
          if (!(yield* mayPrompt(command.authorId, binding.channel)))
            return { _tag: 'Reply', text: 'Only the people this installation lets prompt here (`chat-bridge.prompters`) set what its turns run on.' } as const
          const changed = yield* changeRoute({ thread: binding.thread, [fieldOf[command.name]]: command.value })
          const set = command.name === 'model' ? changed.route.model : command.name === 'effort' ? changed.route.effort : changed.route.agent
          return { _tag: 'Reply', text: `Next turns here use ${set ?? 'the thread default'}.` } as const
        }).pipe(
          Effect.catchTag('ChatBridgeRefused', error => Effect.succeed({ _tag: 'Reply', text: `${error.message}. ${error.hint}` } as const)),
          Effect.catchCause(cause =>
            Effect.as(Effect.logWarning(`a ${where} command failed: ${Cause.pretty(cause)}`), {
              _tag: 'Reply',
              text: 'That did not work; `mao chat-bridge status` says why.',
            } as const),
          ),
        )

      const move = contribute(chatBridgeMove).impl({
        name: 'chat-bridge',
        run: input =>
          Effect.gen(function* () {
            const binding = yield* store.byThread(input.thread)
            if (binding === undefined)
              return yield* new ChatBridgeRefused({
                message: `thread ${input.thread} is not mirrored`,
                hint: 'Mirror it with `mao chat-bridge bind --thread <id> --channel <id>`.',
              })
            const guild = input.guild ?? binding.guild
            if (input.confirm !== true || (input.channel === binding.channel && guild === binding.guild)) return { binding, moved: false }
            const opened = yield* adapter.openThread({ name: binding.name, channel: input.channel, guild })
            yield* store.move({ thread: binding.thread, place: opened.place, channel: opened.channel, guild: opened.guild, url: opened.url })
            yield* adapter
              .post({ place: binding.place, text: `This mirror moved to ${opened.url}; this thread keeps its history.` })
              .pipe(Effect.catchTag('ChatAdapterFailed', error => Effect.logWarning(`the move pointer was not posted: ${error.message}`)))
            yield* adapter.post({ place: opened.place, text: `Mirroring the maocode thread “${binding.name}” here now (moved from ${binding.url}).` })
            return { binding: { ...binding, place: opened.place, channel: opened.channel, guild: opened.guild, url: opened.url }, moved: true }
          }),
      })

      const route = contribute(chatBridgeRoute).impl({
        name: 'chat-bridge',
        run: input => Effect.map(changeRoute(input), binding => ({ binding })),
      })

      const bind = contribute(chatBridgeBind).impl({
        name: 'chat-bridge',
        run: input =>
          Effect.gen(function* () {
            const existing = yield* store.byThread(input.thread)
            if (existing !== undefined) return { binding: existing, created: false }
            const kernel = yield* handle.ready
            const thread = yield* kernel.invoke(threadsGet, { thread: input.thread })
            const name = input.name ?? thread.title
            const binding = yield* openMirror({
              thread: thread.id,
              title: thread.title,
              name,
              createdBy: (yield* CurrentInvocation).participant.id,
              channel: input.channel,
              guild: input.guild,
            })
            return { binding, created: true }
          }).pipe(
            Effect.catchTag('ThreadNotFound', error =>
              Effect.fail(new ChatBridgeRefused({ message: `no thread ${error.thread} to mirror`, hint: 'Pick a thread id from `mao threads list`.' })),
            ),
            Effect.catchTag('ThreadsStorageFailure', error =>
              Effect.fail(
                new ChatBridgeStorageFailed({
                  message: `read the thread to mirror: ${error.message}`,
                  hint: 'Check the installation database with `mao doctor`, then retry.',
                }),
              ),
            ),
          ),
      })

      const bindings = contribute(chatBridgeBindings).impl({ name: 'chat-bridge', run: () => Effect.map(store.all, all => ({ bindings: all })) })

      const unbind = contribute(chatBridgeUnbind).impl({
        name: 'chat-bridge',
        run: input =>
          Effect.gen(function* () {
            const binding = yield* store.byThread(input.thread)
            if (binding === undefined || input.confirm !== true) return { binding: binding ?? null, removed: false }
            yield* store.remove(input.thread)
            yield* adapter
              .post({ place: binding.place, text: 'This thread is no longer mirrored from maocode; its history stays here.' })
              .pipe(Effect.catchTag('ChatAdapterFailed', error => Effect.logWarning(`the closing line was not posted: ${error.message}`)))
            return { binding, removed: true }
          }),
      })

      const status = contribute(chatBridgeStatus).impl({
        name: 'chat-bridge',
        run: () =>
          Effect.gen(function* () {
            return { connection: yield* adapter.connection, bindings: (yield* store.all).length, pauses: yield* pausesNow }
          }),
      })

      const pause = contribute(chatBridgePause).impl({
        name: 'chat-bridge',
        run: input =>
          Effect.gen(function* () {
            if (input.thread !== undefined && input.channel !== undefined)
              return yield* new ChatBridgeRefused({
                message: 'pause one of a thread, a channel or everything, not both',
                hint: 'Pass only `--thread <id>`, only `--channel <id>`, or neither to pause everything.',
              })
            const span = input.for === undefined ? undefined : ChatPauses.durationOf(input.for)
            if (input.for !== undefined && span === undefined)
              return yield* new ChatBridgeRefused({
                message: `“${input.for}” is not a duration`,
                hint: 'Say how long as a number and a unit, such as `30 minutes`, `1 hour` or `2d`, or leave `--for` out to pause until resumed.',
              })
            if (input.thread !== undefined && (yield* store.byThread(input.thread)) === undefined)
              return yield* new ChatBridgeRefused({
                message: `thread ${input.thread} is not mirrored`,
                hint: 'Pick a mirrored thread from `mao chat-bridge bindings`.',
              })
            const now = yield* Clock.currentTimeMillis
            const paused: ChatPause = {
              scope: input.thread !== undefined ? 'thread' : input.channel !== undefined ? 'channel' : 'all',
              target: input.thread ?? input.channel ?? null,
              pausedBy: (yield* CurrentInvocation).participant.id,
              pausedAt: now,
              until: span === undefined ? null : now + span,
            }
            yield* store.pause(paused)
            yield* Queue.offer(pausesChanged, undefined)
            const covered = (yield* store.all).filter(binding => ChatPauses.covers(paused, binding))
            yield* tell(covered, ChatPauses.pausedLine(paused))
            return { pause: paused, mirrors: covered.length }
          }),
      })

      const resume = contribute(chatBridgeResume).impl({
        name: 'chat-bridge',
        run: input =>
          Effect.gen(function* () {
            const scope = input.thread !== undefined ? 'thread' : input.channel !== undefined ? 'channel' : 'all'
            const target = input.thread ?? input.channel ?? null
            const found = (yield* store.pauses).find(each => each.scope === scope && each.target === target)
            if (found === undefined) return { resumed: null, mirrors: 0 }
            const freed = yield* endPause(found, (yield* CurrentInvocation).participant.id)
            return { resumed: found, mirrors: freed.length }
          }),
      })

      const exposures = exposeTools({
        name: 'chat-bridge',
        entries: [
          {
            _tag: 'Tool',
            operation: chatBridgeStatus.id,
            render: {
              _tag: 'Text',
              lines: [
                '{connection.platform}: {connection.state}[[ as {connection.bot}]]',
                'mirrored threads: {bindings}',
                { each: 'pauses', empty: 'answering everywhere', lines: ['paused: {scope} {target|default:everything} by {pausedBy}[[ until {until|time}]]'] },
                '[[{connection.problem}: ]]{connection.hint}',
              ],
            },
          },
          {
            _tag: 'Tool',
            operation: chatBridgePause.id,
            render: { _tag: 'Text', lines: ['paused {pause.scope} {pause.target|default:everything}[[ until {pause.until|time}]] · {mirrors} mirrors told'] },
          },
          {
            _tag: 'Tool',
            operation: chatBridgeResume.id,
            render: { _tag: 'Text', lines: ['[[resumed {resumed.scope} {resumed.target|default:everything} · ]]{mirrors} mirrors told'] },
          },
          {
            _tag: 'Tool',
            operation: chatBridgeBindings.id,
            render: { _tag: 'Text', lines: [{ each: 'bindings', empty: 'no thread is mirrored', lines: ['{thread} → {name} · channel {channel} · {url}'] }] },
          },
          {
            _tag: 'Tool',
            operation: chatBridgeBind.id,
            render: { _tag: 'Text', lines: ['{created|yes:mirroring}{created|no:already mirrored} {binding.thread} → {binding.name}', '{binding.url}'] },
          },
          {
            _tag: 'Tool',
            operation: chatBridgeRoute.id,
            render: {
              _tag: 'Text',
              lines: [
                '{binding.thread} → model {binding.route.model|default:default} · effort {binding.route.effort|default:default} · profile {binding.route.agent|default:default}',
              ],
            },
          },
          {
            _tag: 'Tool',
            operation: chatBridgeMove.id,
            render: { _tag: 'Text', lines: ['{moved|yes:moved}{moved|no:would move (pass --confirm)} {binding.thread} → {binding.url}'] },
          },
          {
            _tag: 'Tool',
            operation: chatBridgeUnbind.id,
            render: {
              _tag: 'Text',
              lines: ['{removed|yes:stopped mirroring}{removed|no:would stop mirroring (pass --confirm)} {binding.thread} → {binding.url}'],
            },
          },
        ],
      })

      const serve = contribute(chatBridgeServe).impl({
        name: 'chat-bridge',
        run: () =>
          Stream.unwrap(
            Effect.gen(function* () {
              const guilds = [...new Set((yield* store.all.pipe(Effect.orElseSucceed(() => []))).map(binding => binding.guild))]
              yield* adapter.listen({ guilds, message: relayIn, command: answerCommand })
              yield* Effect.forkScoped(pauseTimer)
              return Stream.concat(Stream.fromEffect(adapter.connection), Stream.never)
            }),
          ),
      })

      return [mirrorOut, bind, bindings, unbind, status, route, move, pause, resume, serve, whenLoaded(exposures)]
    }),
  })
